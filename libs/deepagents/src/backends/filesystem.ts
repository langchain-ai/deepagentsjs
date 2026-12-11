/**
 * FilesystemBackend: Read and write files directly from the filesystem.
 *
 * Security and search upgrades:
 * - Secure path resolution with root containment when in virtual_mode (sandboxed to cwd)
 * - Prevent symlink-following on file I/O using O_NOFOLLOW when available
 * - Ripgrep-powered grep with literal (fixed-string) search, plus substring fallback
 *   and optional glob include filtering, while preserving virtual path behavior
 */

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import fg from "fast-glob";
import micromatch from "micromatch";
import type {
  BackendProtocolV2,
  DeleteResult,
  EditResult,
  FileDownloadResponse,
  FileInfo,
  FileUploadResponse,
  GlobResult,
  GrepMatch,
  GrepResult,
  LsResult,
  ReadRawResult,
  ReadResult,
  WriteResult,
} from "./protocol.js";
import { applyGrepMaxCount } from "./protocol.js";
import {
  checkEmptyContent,
  getMimeType,
  isTextMimeType,
  literalLineMatcher,
  normalizeReadPagination,
  performStringReplacement,
} from "./utils.js";
import { setRealpath } from "./realpath.js";
import { setPin, type AuthorizeFn, type PinOptions } from "./pin.js";

const SUPPORTS_NOFOLLOW = fsSync.constants.O_NOFOLLOW !== undefined;

/**
 * Linux exposes each open descriptor as `/proc/self/fd/<n>`: reading the link
 * gives the real path of what is open, and resolving through it stays inside
 * that directory. Elsewhere the pin hook is not installed.
 */
const PROC_FD = "/proc/self/fd";
const SUPPORTS_PIN = process.platform === "linux" && fsSync.existsSync(PROC_FD);
/**
 * `O_PATH` (not exported by Node; this is its value on every Linux architecture
 * Node supports) pins a directory without needing read permission on it.
 */
const O_PATH = 0o10000000;
const DIR_FLAGS = O_PATH | fsSync.constants.O_DIRECTORY;

/** A parent directory held open for one operation by `runPinned`. */
interface PinnedDir {
  /** The directory's path as `resolvePath` produces it. */
  parent: string;
  handle: fs.FileHandle;
}

function notFound(nativePath: string): NodeJS.ErrnoException {
  return Object.assign(
    new Error(`ENOENT: no such file or directory, '${nativePath}'`),
    { code: "ENOENT" },
  );
}

/** A Windows drive root (`C:\`) or network-share root (`\\server\share\`). */
const WIN32_VOLUME_ROOT =
  /^(?:[A-Za-z]:[\\/]|[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+[\\/]?)$/;

/**
 * Convert a native absolute path to the `/`-rooted form tool paths use. POSIX
 * paths are returned unchanged; Windows paths drop their drive or share root
 * and use `/`. Throws for any other form (e.g. `\\?\` device paths).
 *
 * @internal Exported for tests.
 */
export function toSlashRootedPath(nativePath: string): string {
  if (nativePath.startsWith("/")) {
    return nativePath;
  }
  const { root } = path.win32.parse(nativePath);
  if (!WIN32_VOLUME_ROOT.test(root)) {
    throw new Error(`Cannot map '${nativePath}' to a tool path`);
  }
  const segments = nativePath.slice(root.length).split(/[\\/]/);
  return `/${segments.filter(Boolean).join("/")}`;
}

/** Matches Linux's MAXSYMLINKS, bounding symlink cycles when resolving real paths. */
const MAX_SYMLINK_HOPS = 40;

/**
 * Backend that reads and writes files directly from the filesystem.
 *
 * Files are accessed using their actual filesystem paths. Relative paths are
 * resolved relative to the current working directory. Content is read/written
 * as plain text, and metadata (timestamps) are derived from filesystem stats.
 */
export class FilesystemBackend implements BackendProtocolV2 {
  readonly supportsGrepIgnoreCase = true;

  protected cwd: string;
  protected virtualMode: boolean;
  private maxFileSizeBytes: number;
  private readonly pinnedDir = new AsyncLocalStorage<PinnedDir>();

  constructor(
    options: {
      rootDir?: string;
      virtualMode?: boolean;
      maxFileSizeMb?: number;
    } = {},
  ) {
    const { rootDir, virtualMode = false, maxFileSizeMb = 10 } = options;
    this.cwd = rootDir ? path.resolve(rootDir) : process.cwd();
    this.virtualMode = virtualMode;
    this.maxFileSizeBytes = maxFileSizeMb * 1024 * 1024;
    setRealpath(this, (key) => this.resolveRealPath(key));
    if (SUPPORTS_PIN) {
      setPin(this, (key, options, authorize, operation) =>
        this.runPinned(key, options, authorize, operation),
      );
    }
  }

  /**
   * Resolve a file path with security checks.
   *
   * When virtualMode=true, treat incoming paths as virtual absolute paths under
   * this.cwd, disallow traversal (.., ~) and ensure resolved path stays within root.
   * When virtualMode=false, preserve legacy behavior: absolute paths are allowed
   * as-is; relative paths resolve under cwd.
   *
   * @param key - File path (absolute, relative, or virtual when virtualMode=true)
   * @returns Resolved absolute path string
   * @throws Error if path traversal detected or path outside root
   */
  protected resolvePath(key: string): string {
    if (this.virtualMode) {
      const vpath = key.startsWith("/") ? key : "/" + key;
      if (vpath.includes("..") || vpath.startsWith("~")) {
        throw new Error("Path traversal not allowed");
      }
      const full = path.resolve(this.cwd, vpath.substring(1));
      const relative = path.relative(this.cwd, full);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Path: ${full} outside root directory: ${this.cwd}`);
      }
      return full;
    }

    if (path.isAbsolute(key)) {
      return key;
    }
    return path.resolve(this.cwd, key);
  }

  /**
   * resolvePath()'s containment check is lexical, so a symlink component
   * (intermediate, or the leaf when includeLeaf) can alias a location
   * outside the virtual root. Resolve the deepest existing segment for real
   * and reject only if that escapes the root; includeLeaf is false only for
   * delete(), which may target a symlink itself without following it.
   */
  private async assertRealPathWithinRoot(
    resolvedPath: string,
    filePath: string,
    { includeLeaf }: { includeLeaf: boolean },
  ): Promise<string> {
    if (!this.virtualMode) {
      return resolvedPath;
    }

    let realRoot: string;
    try {
      realRoot = await fs.realpath(this.cwd);
    } catch {
      return resolvedPath;
    }

    const relative = path.relative(this.cwd, resolvedPath);
    const segments = relative.split(path.sep).filter(Boolean);
    const checkedSegments = includeLeaf ? segments : segments.slice(0, -1);

    let current = this.cwd;
    for (const segment of checkedSegments) {
      const next = path.join(current, segment);
      try {
        await fs.lstat(next);
      } catch (e) {
        if (!includeLeaf) {
          throw e;
        }
        break;
      }
      current = next;
    }

    const realAnchor = await fs.realpath(current);
    const realRelative = path.relative(realRoot, realAnchor);
    if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
      throw new Error(`Path '${filePath}' resolves outside root directory`);
    }

    if (!includeLeaf) {
      return path.join(realAnchor, path.basename(resolvedPath));
    }
    return current === resolvedPath ? realAnchor : resolvedPath;
  }

  /**
   * Resolve `key` to the path an operation would actually touch, following
   * symlinks in every existing segment (including dangling ones). Missing
   * trailing segments are kept as given.
   *
   * Paths inside the root keep the root's configured form. In virtual mode the
   * result is a virtual path, and a target outside the root throws.
   */
  private async resolveRealPath(key: string): Promise<string> {
    const missing: string[] = [];
    let anchor = this.resolvePath(key);
    let realAnchor: string;
    let hops = 0;
    while (true) {
      if (hops > MAX_SYMLINK_HOPS) {
        throw new Error(`Too many symlinks resolving '${key}'`);
      }
      try {
        realAnchor = await fs.realpath(anchor);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          throw error;
        }
        const link = await fs.readlink(anchor).catch(() => null);
        if (link !== null) {
          hops += 1;
          anchor = path.resolve(path.dirname(anchor), link);
          continue;
        }
        const parent = path.dirname(anchor);
        if (parent === anchor) {
          throw error;
        }
        missing.unshift(path.basename(anchor));
        anchor = parent;
      }
    }
    return this.toToolPath(path.join(realAnchor, ...missing), key);
  }

  /**
   * Map a native real path to the tool path form. Paths inside the root keep
   * the root's configured form; in virtual mode a path outside the root throws.
   */
  private async toToolPath(realPath: string, key: string): Promise<string> {
    let realRoot: string;
    try {
      realRoot = await fs.realpath(this.cwd);
    } catch {
      realRoot = this.cwd;
    }
    const relative = path.relative(realRoot, realPath);
    const insideRoot =
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative);

    if (this.virtualMode) {
      if (!insideRoot) {
        throw new Error(`Path '${key}' resolves outside root directory`);
      }
      return `/${relative.split(path.sep).filter(Boolean).join("/")}`;
    }
    return toSlashRootedPath(
      insideRoot ? path.join(this.cwd, relative) : realPath,
    );
  }

  /**
   * {@link PinFn} implementation. Opens the deepest existing directory above
   * `key`, authorizes the real path the kernel reports for it, creates any
   * missing directories beneath it without following symlinks (when
   * `options.create`), then runs `operation` with I/O on `key` routed through
   * the open directory. A path component swapped after the directory is
   * opened cannot redirect the operation.
   */
  private async runPinned<T extends { error?: string }>(
    key: string,
    options: PinOptions,
    authorize: AuthorizeFn,
    operation: () => Promise<T>,
  ): Promise<T | { error: string }> {
    const pinned = await this.pinParent(key, options, authorize);
    if (pinned === undefined) {
      return operation();
    }
    if (!("handle" in pinned)) {
      return pinned;
    }
    const fdPath = `${PROC_FD}/${pinned.handle.fd}/`;
    try {
      const result = await this.pinnedDir.run(pinned, operation);
      // Report the directory as the caller named it, not by descriptor.
      return typeof result.error === "string"
        ? {
            ...result,
            error: result.error.replaceAll(fdPath, `${pinned.parent}/`),
          }
        : result;
    } finally {
      await pinned.handle.close();
    }
  }

  /**
   * Open and authorize the parent directory for {@link runPinned}. Returns
   * `undefined` when `key` has no parent to pin (the root), and throws when
   * the directory cannot be pinned.
   */
  private async pinParent(
    key: string,
    options: PinOptions,
    authorize: AuthorizeFn,
  ): Promise<PinnedDir | { error: string } | undefined> {
    const target = this.resolvePath(key);
    const parent = path.dirname(target);
    if (parent === target || (this.virtualMode && target === this.cwd)) {
      return undefined;
    }

    const missing: string[] = [];
    let dir = parent;
    let handle: fs.FileHandle | undefined;
    while (handle === undefined) {
      try {
        handle = await fs.open(dir, DIR_FLAGS);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const next = path.dirname(dir);
        if ((code !== "ENOENT" && code !== "ENOTDIR") || next === dir) {
          throw error;
        }
        missing.unshift(path.basename(dir));
        dir = next;
      }
    }

    let current = dir;
    try {
      const realDir = await fs.readlink(`${PROC_FD}/${handle.fd}`);
      if (realDir.endsWith(" (deleted)")) {
        throw notFound(dir);
      }
      const realPath = await this.toToolPath(
        path.join(realDir, ...missing, path.basename(target)),
        key,
      );
      const denied = await authorize(realPath);
      if (denied !== undefined) {
        await handle.close();
        return { error: denied };
      }
      if (missing.length > 0 && !options.create) {
        throw notFound(target);
      }

      for (const segment of missing) {
        const child = `${PROC_FD}/${handle.fd}/${segment}`;
        try {
          await fs.mkdir(child);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
            throw error;
          }
        }
        const next = await fs.open(
          child,
          DIR_FLAGS | fsSync.constants.O_NOFOLLOW,
        );
        const previous = handle;
        handle = next;
        current = path.join(current, segment);
        await previous.close();
      }
      return { parent, handle };
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
      ) {
        error.message = error.message.replaceAll(
          `${PROC_FD}/${handle.fd}/`,
          `${current}/`,
        );
      }
      await handle.close();
      throw error;
    }
  }

  /**
   * The path to use for I/O on `resolvedPath`: routed through the directory
   * pinned by {@link runPinned} when it is the parent, otherwise unchanged.
   */
  private ioPath(resolvedPath: string): string {
    return this.pinnedPath(resolvedPath) ?? resolvedPath;
  }

  private pinnedPath(resolvedPath: string): string | undefined {
    const pinned = this.pinnedDir.getStore();
    return pinned !== undefined && path.dirname(resolvedPath) === pinned.parent
      ? `${PROC_FD}/${pinned.handle.fd}/${path.basename(resolvedPath)}`
      : undefined;
  }

  /**
   * Resolve the concrete path to unlink for a virtual delete operation.
   */
  private async resolveDeletePath(
    resolvedPath: string,
    filePath: string,
  ): Promise<string> {
    return this.assertRealPathWithinRoot(resolvedPath, filePath, {
      includeLeaf: false,
    });
  }

  /**
   * List files and directories in the specified directory (non-recursive).
   *
   * @param dirPath - Absolute directory path to list files from
   * @returns List of FileInfo objects for files and directories directly in the directory.
   *          Directories have a trailing / in their path and is_dir=true.
   */
  async ls(dirPath: string): Promise<LsResult> {
    try {
      const resolvedPath = this.resolvePath(dirPath);
      await this.assertRealPathWithinRoot(resolvedPath, dirPath, {
        includeLeaf: true,
      });
      const stat = await fs.stat(resolvedPath);

      if (!stat.isDirectory()) {
        return { files: [] };
      }

      const entries = await fs.readdir(resolvedPath, { withFileTypes: true });
      const results: FileInfo[] = [];

      const cwdStr = this.cwd.endsWith(path.sep)
        ? this.cwd
        : this.cwd + path.sep;

      for (const entry of entries) {
        const fullPath = path.join(resolvedPath, entry.name);

        try {
          const entryStat = await fs.stat(fullPath);
          const isFile = entryStat.isFile();
          const isDir = entryStat.isDirectory();

          if (!this.virtualMode) {
            // Non-virtual mode: use absolute paths
            if (isFile) {
              results.push({
                path: fullPath,
                is_dir: false,
                size: entryStat.size,
                modified_at: entryStat.mtime.toISOString(),
              });
            } else if (isDir) {
              results.push({
                path: fullPath + path.sep,
                is_dir: true,
                size: 0,
                modified_at: entryStat.mtime.toISOString(),
              });
            }
          } else {
            let relativePath: string;
            if (fullPath.startsWith(cwdStr)) {
              relativePath = fullPath.substring(cwdStr.length);
            } else if (fullPath.startsWith(this.cwd)) {
              relativePath = fullPath
                .substring(this.cwd.length)
                .replace(/^[/\\]/, "");
            } else {
              relativePath = fullPath;
            }

            relativePath = relativePath.split(path.sep).join("/");
            const virtPath = "/" + relativePath;

            if (isFile) {
              results.push({
                path: virtPath,
                is_dir: false,
                size: entryStat.size,
                modified_at: entryStat.mtime.toISOString(),
              });
            } else if (isDir) {
              results.push({
                path: virtPath + "/",
                is_dir: true,
                size: 0,
                modified_at: entryStat.mtime.toISOString(),
              });
            }
          }
        } catch {
          // Skip entries we can't stat
          continue;
        }
      }

      results.sort((a, b) => a.path.localeCompare(b.path));
      return { files: results };
    } catch {
      return { files: [] };
    }
  }

  /**
   * Read file content with line numbers.
   *
   * @param filePath - Absolute or relative file path
   * @param offset - Line offset to start reading from (0-indexed)
   * @param limit - Maximum number of lines to read
   * @returns Formatted file content with line numbers, or error message
   */
  async read(
    filePath: string,
    offset: number = 0,
    limit: number = 500,
  ): Promise<ReadResult> {
    try {
      const resolvedPath = this.resolvePath(filePath);
      await this.assertRealPathWithinRoot(resolvedPath, filePath, {
        includeLeaf: true,
      });
      const ioPath = this.ioPath(resolvedPath);

      const mimeType = getMimeType(filePath);
      const isBinary = !isTextMimeType(mimeType);

      let content: string;
      if (SUPPORTS_NOFOLLOW) {
        const stat = await fs.stat(ioPath);
        if (!stat.isFile()) {
          return { error: `File '${filePath}' not found` };
        }
        const fd = await fs.open(
          ioPath,
          fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW,
        );
        try {
          if (isBinary) {
            const buffer = await fd.readFile();
            return { content: new Uint8Array(buffer), mimeType };
          }
          content = await fd.readFile({ encoding: "utf-8" });
        } finally {
          await fd.close();
        }
      } else {
        const stat = await fs.lstat(ioPath);
        if (stat.isSymbolicLink()) {
          return { error: `Symlinks are not allowed: ${filePath}` };
        }
        if (!stat.isFile()) {
          return { error: `File '${filePath}' not found` };
        }
        if (isBinary) {
          const buffer = await fs.readFile(ioPath);
          return { content: new Uint8Array(buffer), mimeType };
        }
        content = await fs.readFile(ioPath, "utf-8");
      }

      const emptyMsg = checkEmptyContent(content);
      if (emptyMsg) {
        return { content: emptyMsg, mimeType };
      }

      const { offset: normalizedOffset, limit: normalizedLimit } =
        normalizeReadPagination(offset, limit);
      const lines = content.split("\n");
      const totalLines =
        lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
      const sliceEndIdx = Math.min(
        normalizedOffset + normalizedLimit,
        lines.length,
      );
      const endIdx = Math.min(normalizedOffset + normalizedLimit, totalLines);

      if (normalizedOffset >= totalLines) {
        return {
          error: `Line offset ${normalizedOffset} exceeds file length (${totalLines} lines)`,
        };
      }

      const selectedLines = lines.slice(normalizedOffset, sliceEndIdx);
      if (selectedLines.length === 0 || normalizedLimit === 0) {
        return { content: selectedLines.join("\n"), mimeType };
      }
      return {
        content: selectedLines.join("\n"),
        mimeType,
        totalLines,
        startLine: normalizedOffset + 1,
        endLine: endIdx,
        nextOffset: endIdx < totalLines ? endIdx : undefined,
      };
    } catch (e: any) {
      return { error: `Error reading file '${filePath}': ${e.message}` };
    }
  }

  /**
   * Read file content as raw FileData.
   *
   * @param filePath - Absolute file path
   * @returns ReadRawResult with raw file data on success or error on failure
   */
  async readRaw(filePath: string): Promise<ReadRawResult> {
    const resolvedPath = this.resolvePath(filePath);
    await this.assertRealPathWithinRoot(resolvedPath, filePath, {
      includeLeaf: true,
    });

    const mimeType = getMimeType(filePath);
    const isBinary = !isTextMimeType(mimeType);

    let content: string;
    let stat: fsSync.Stats;

    if (SUPPORTS_NOFOLLOW) {
      stat = await fs.stat(resolvedPath);
      if (!stat.isFile()) {
        return { error: `File '${filePath}' not found` };
      }
      const fd = await fs.open(
        resolvedPath,
        fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW,
      );
      try {
        if (isBinary) {
          const buffer = await fd.readFile();
          return {
            data: {
              content: new Uint8Array(buffer),
              mimeType,
              created_at: stat.ctime.toISOString(),
              modified_at: stat.mtime.toISOString(),
            },
          };
        }
        content = await fd.readFile({ encoding: "utf-8" });
      } finally {
        await fd.close();
      }
    } else {
      stat = await fs.lstat(resolvedPath);
      if (stat.isSymbolicLink()) {
        return { error: `Symlinks are not allowed: ${filePath}` };
      }
      if (!stat.isFile()) {
        return { error: `File '${filePath}' not found` };
      }
      if (isBinary) {
        const buffer = await fs.readFile(resolvedPath);
        return {
          data: {
            content: new Uint8Array(buffer),
            mimeType,
            created_at: stat.ctime.toISOString(),
            modified_at: stat.mtime.toISOString(),
          },
        };
      }
      content = await fs.readFile(resolvedPath, "utf-8");
    }

    return {
      data: {
        content,
        mimeType,
        created_at: stat.ctime.toISOString(),
        modified_at: stat.mtime.toISOString(),
      },
    };
  }

  /**
   * Write content to a file, creating it or overwriting it if it already exists.
   * Returns WriteResult. External storage sets filesUpdate=null.
   */
  async write(filePath: string, content: string): Promise<WriteResult> {
    try {
      const resolvedPath = this.resolvePath(filePath);
      await this.assertRealPathWithinRoot(resolvedPath, filePath, {
        includeLeaf: true,
      });
      const ioPath = this.ioPath(resolvedPath);

      const mimeType = getMimeType(filePath);
      const isBinary = !isTextMimeType(mimeType);

      try {
        const stat = await fs.lstat(ioPath);
        if (stat.isSymbolicLink()) {
          return {
            error: `Cannot write to ${filePath} because it is a symlink. Symlinks are not allowed.`,
          };
        }
      } catch {
        // File doesn't exist, good to proceed
      }

      await fs.mkdir(path.dirname(ioPath), { recursive: true });

      if (SUPPORTS_NOFOLLOW) {
        const flags =
          fsSync.constants.O_WRONLY |
          fsSync.constants.O_CREAT |
          fsSync.constants.O_TRUNC |
          fsSync.constants.O_NOFOLLOW;

        const fd = await fs.open(ioPath, flags, 0o644);
        try {
          if (isBinary) {
            const buffer = Buffer.from(content, "base64");
            await fd.writeFile(buffer);
          } else {
            await fd.writeFile(content, "utf-8");
          }
        } finally {
          await fd.close();
        }
      } else {
        if (isBinary) {
          const buffer = Buffer.from(content, "base64");
          await fs.writeFile(ioPath, buffer);
        } else {
          await fs.writeFile(ioPath, content, "utf-8");
        }
      }

      return { path: filePath, filesUpdate: null };
    } catch (e: any) {
      return { error: `Error writing file '${filePath}': ${e.message}` };
    }
  }

  /**
   * Delete a file or directory from the filesystem.
   *
   * Files are unlinked. Directories are removed recursively along with all of
   * their contents. Symlinks are removed as links and never followed into their
   * targets.
   */
  async delete(filePath: string): Promise<DeleteResult> {
    try {
      const resolvedPath = this.resolvePath(filePath);

      if (this.virtualMode && resolvedPath === this.cwd) {
        const realRoot = await fs.realpath(this.cwd);
        const entries = await fs.readdir(realRoot, { withFileTypes: true });
        await Promise.all(
          entries.map((entry) =>
            fs.rm(path.join(realRoot, entry.name), {
              recursive: true,
              force: false,
            }),
          ),
        );
        return { path: filePath, filesUpdate: null };
      }

      const deletePath =
        this.pinnedPath(resolvedPath) ??
        (await this.resolveDeletePath(resolvedPath, filePath));
      const stat = await fs.lstat(deletePath).catch(() => null);

      if (!stat) {
        return { error: `Error: '${filePath}' not found` };
      }

      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        await fs.rm(deletePath, { recursive: true, force: false });
      } else {
        await fs.unlink(deletePath);
      }

      return { path: filePath, filesUpdate: null };
    } catch (error: unknown) {
      const message =
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
          ? error.message
          : String(error);
      return { error: `Error deleting '${filePath}': ${message}` };
    }
  }

  /**
   * Edit a file by replacing string occurrences.
   * Returns EditResult. External storage sets filesUpdate=null.
   */
  async edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll: boolean = false,
  ): Promise<EditResult> {
    try {
      const resolvedPath = this.resolvePath(filePath);
      await this.assertRealPathWithinRoot(resolvedPath, filePath, {
        includeLeaf: true,
      });
      const ioPath = this.ioPath(resolvedPath);

      let content: string;

      if (SUPPORTS_NOFOLLOW) {
        const stat = await fs.stat(ioPath);
        if (!stat.isFile()) {
          return { error: `Error: File '${filePath}' not found` };
        }

        const fd = await fs.open(
          ioPath,
          fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW,
        );
        try {
          content = await fd.readFile({ encoding: "utf-8" });
        } finally {
          await fd.close();
        }
      } else {
        const stat = await fs.lstat(ioPath);
        if (stat.isSymbolicLink()) {
          return { error: `Error: Symlinks are not allowed: ${filePath}` };
        }
        if (!stat.isFile()) {
          return { error: `Error: File '${filePath}' not found` };
        }
        content = await fs.readFile(ioPath, "utf-8");
      }

      const result = performStringReplacement(
        content,
        oldString,
        newString,
        replaceAll,
      );

      if (typeof result === "string") {
        return { error: result };
      }

      const [newContent, occurrences] = result;

      // Write securely
      if (SUPPORTS_NOFOLLOW) {
        const flags =
          fsSync.constants.O_WRONLY |
          fsSync.constants.O_TRUNC |
          fsSync.constants.O_NOFOLLOW;

        const fd = await fs.open(ioPath, flags);
        try {
          await fd.writeFile(newContent, "utf-8");
        } finally {
          await fd.close();
        }
      } else {
        await fs.writeFile(ioPath, newContent, "utf-8");
      }

      return { path: filePath, filesUpdate: null, occurrences: occurrences };
    } catch (e: any) {
      return { error: `Error editing file '${filePath}': ${e.message}` };
    }
  }

  /**
   * Search for a literal text pattern in files.
   *
   * Uses ripgrep if available, falling back to substring search.
   *
   * @param pattern - Literal string to search for (NOT regex).
   * @param dirPath - Directory or file path to search in. Defaults to current directory.
   * @param glob - Optional glob pattern to filter which files to search.
   * @param maxCount - Optional cap on the total number of matches returned.
   *                   When the cap is hit, results are flagged `truncated: true`.
   * @param options.ignoreCase - Match the pattern case-insensitively.
   * @returns List of GrepMatch dicts containing path, line number, and matched text.
   */
  async grep(
    pattern: string,
    dirPath: string = "/",
    glob: string | null = null,
    maxCount: number | null = null,
    options: { ignoreCase?: boolean } = {},
  ): Promise<GrepResult> {
    const ignoreCase = options.ignoreCase === true;
    // Resolve base path
    let baseFull: string;
    try {
      baseFull = this.resolvePath(dirPath || ".");
      await this.assertRealPathWithinRoot(baseFull, dirPath, {
        includeLeaf: true,
      });
    } catch {
      return { matches: [] };
    }

    try {
      await fs.stat(baseFull);
    } catch {
      return { matches: [] };
    }

    // Try ripgrep first (with -F flag for literal search), fallback to substring search
    let results = await this.ripgrepSearch(pattern, baseFull, glob, ignoreCase);
    if (results === null) {
      results = await this.literalSearch(pattern, baseFull, glob, ignoreCase);
    }

    const matches: GrepMatch[] = [];
    for (const [fpath, items] of Object.entries(results)) {
      for (const [lineNum, lineText] of items) {
        matches.push({ path: fpath, line: lineNum, text: lineText });
      }
    }
    return applyGrepMaxCount({ result: { matches }, maxCount });
  }

  /**
   * Search using ripgrep with fixed-string (literal) mode.
   *
   * @param pattern - Literal string to search for (unescaped).
   * @param baseFull - Resolved base path to search in.
   * @param includeGlob - Optional glob pattern to filter files.
   * @param ignoreCase - Match the pattern case-insensitively.
   * @returns Dict mapping file paths to list of (line_number, line_text) tuples.
   *          Returns null if ripgrep is unavailable or times out.
   */
  private async ripgrepSearch(
    pattern: string,
    baseFull: string,
    includeGlob: string | null,
    ignoreCase: boolean,
  ): Promise<Record<string, Array<[number, string]>> | null> {
    return new Promise((resolve) => {
      // -F enables fixed-string (literal) mode
      const args = ["--json", "-F"];
      if (ignoreCase) {
        args.push("-i");
      }
      if (includeGlob) {
        args.push("--glob", includeGlob);
      }
      args.push("--", pattern, baseFull);

      const proc = spawn("rg", args, { timeout: 30000 });
      const results: Record<string, Array<[number, string]>> = {};
      let output = "";

      proc.stdout.on("data", (data) => {
        output += data.toString();
      });

      proc.on("close", (code) => {
        if (code !== 0 && code !== 1) {
          // Error (code 1 means no matches, which is ok)
          resolve(null);
          return;
        }

        for (const line of output.split("\n")) {
          if (!line.trim()) continue;
          try {
            const data = JSON.parse(line);
            if (data.type !== "match") continue;

            const pdata = data.data || {};
            const ftext = pdata.path?.text;
            if (!ftext) continue;

            let virtPath: string;
            if (this.virtualMode) {
              try {
                const resolved = path.resolve(ftext);
                const relative = path.relative(this.cwd, resolved);
                if (relative.startsWith("..")) continue;
                const normalizedRelative = relative.split(path.sep).join("/");
                virtPath = "/" + normalizedRelative;
              } catch {
                continue;
              }
            } else {
              virtPath = ftext;
            }

            const ln = pdata.line_number;
            const lt = pdata.lines?.text?.replace(/\n$/, "") || "";
            if (ln === undefined) continue;

            if (!results[virtPath]) {
              results[virtPath] = [];
            }
            results[virtPath].push([ln, lt]);
          } catch {
            // Skip invalid JSON
            continue;
          }
        }

        resolve(results);
      });

      proc.on("error", () => {
        resolve(null);
      });
    });
  }

  /**
   * Fallback search using literal substring matching when ripgrep is unavailable.
   *
   * Recursively searches files, respecting maxFileSizeBytes limit.
   *
   * @param pattern - Literal string to search for.
   * @param baseFull - Resolved base path to search in.
   * @param includeGlob - Optional glob pattern to filter files by name.
   * @param ignoreCase - Match the pattern case-insensitively.
   * @returns Dict mapping file paths to list of (line_number, line_text) tuples.
   */
  private async literalSearch(
    pattern: string,
    baseFull: string,
    includeGlob: string | null,
    ignoreCase: boolean,
  ): Promise<Record<string, Array<[number, string]>>> {
    const results: Record<string, Array<[number, string]>> = {};
    const matchesLine = literalLineMatcher(pattern, ignoreCase);
    const stat = await fs.stat(baseFull);

    // A file target searches that file only. Enumerating `dirname(baseFull)`
    // instead would return sibling and descendant matches, which the ripgrep
    // path never does. Non-regular targets (devices, FIFOs) are skipped rather
    // than read.
    //
    // `onlyFiles: true` with `followSymbolicLinks: false` drops symlink entries
    // at enumeration, so we never `readFile` a symlink target (which would
    // bypass the O_NOFOLLOW protection used by read()/write()/edit() and escape
    // the search root). This matches ripgrep's default no-follow behavior, so
    // the fallback and primary grep paths return the same files.
    const files = stat.isDirectory()
      ? await fg("**/*", {
          cwd: baseFull,
          absolute: true,
          onlyFiles: true,
          dot: true,
          followSymbolicLinks: false,
        })
      : stat.isFile()
        ? [baseFull]
        : [];

    for (const fp of files) {
      try {
        // Skip binary files
        const mimeType = getMimeType(fp);
        if (!isTextMimeType(mimeType)) {
          continue;
        }

        // Filter by glob if provided
        if (
          includeGlob &&
          !micromatch.isMatch(path.basename(fp), includeGlob)
        ) {
          continue;
        }

        // Check file size
        const stat = await fs.stat(fp);
        if (stat.size > this.maxFileSizeBytes) {
          continue;
        }

        // Read and search using literal substring matching
        const content = await fs.readFile(fp, "utf-8");
        const lines = content.split("\n");

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (matchesLine(line)) {
            let virtPath: string;
            if (this.virtualMode) {
              try {
                const relative = path.relative(this.cwd, fp);
                if (relative.startsWith("..")) continue;
                const normalizedRelative = relative.split(path.sep).join("/");
                virtPath = "/" + normalizedRelative;
              } catch {
                continue;
              }
            } else {
              virtPath = fp;
            }

            if (!results[virtPath]) {
              results[virtPath] = [];
            }
            results[virtPath].push([i + 1, line]);
          }
        }
      } catch {
        // Skip files we can't read
        continue;
      }
    }

    return results;
  }

  /**
   * Structured glob matching returning FileInfo objects.
   */
  async glob(pattern: string, searchPath: string = "/"): Promise<GlobResult> {
    if (pattern.startsWith("/")) {
      pattern = pattern.substring(1);
    }

    let resolvedSearchPath: string;
    try {
      resolvedSearchPath =
        searchPath === "/" ? this.cwd : this.resolvePath(searchPath);
      await this.assertRealPathWithinRoot(resolvedSearchPath, searchPath, {
        includeLeaf: true,
      });
    } catch {
      return { files: [] };
    }

    try {
      const stat = await fs.stat(resolvedSearchPath);
      if (!stat.isDirectory()) {
        return { files: [] };
      }
    } catch {
      return { files: [] };
    }

    const results: FileInfo[] = [];

    try {
      // `followSymbolicLinks: false` stops fast-glob from descending into
      // symlinked directories, which otherwise loop forever on a self-
      // referential symlink (e.g. `sub/sub -> .`) until the OS throws ELOOP.
      // `onlyFiles: false` (rather than `true`) is deliberate: fast-glob's
      // `onlyFiles` filter uses lstat and would drop symlinks-to-files entirely,
      // regressing results like `alias.ts -> real.ts`. The `stat().isFile()`
      // check below follows each link to re-include those files while excluding
      // directories.
      const matches = await fg(pattern, {
        cwd: resolvedSearchPath,
        absolute: true,
        onlyFiles: false,
        dot: true,
        followSymbolicLinks: false,
      });

      for (const matchedPath of matches) {
        try {
          const stat = await fs.stat(matchedPath);
          if (!stat.isFile()) continue;

          // Normalize fast-glob paths to platform separators
          // fast-glob returns forward slashes on all platforms, but we need
          // platform-native separators for path comparisons on Windows
          const normalizedPath = matchedPath.split("/").join(path.sep);

          if (!this.virtualMode) {
            results.push({
              path: normalizedPath,
              is_dir: false,
              size: stat.size,
              modified_at: stat.mtime.toISOString(),
            });
          } else {
            const cwdStr = this.cwd.endsWith(path.sep)
              ? this.cwd
              : this.cwd + path.sep;
            let relativePath: string;

            if (normalizedPath.startsWith(cwdStr)) {
              relativePath = normalizedPath.substring(cwdStr.length);
            } else if (normalizedPath.startsWith(this.cwd)) {
              relativePath = normalizedPath
                .substring(this.cwd.length)
                .replace(/^[/\\]/, "");
            } else {
              relativePath = normalizedPath;
            }

            relativePath = relativePath.split(path.sep).join("/");
            const virt = "/" + relativePath;
            results.push({
              path: virt,
              is_dir: false,
              size: stat.size,
              modified_at: stat.mtime.toISOString(),
            });
          }
        } catch {
          // Skip files we can't stat
          continue;
        }
      }
    } catch {
      // Ignore glob errors
    }

    results.sort((a, b) => a.path.localeCompare(b.path));
    return { files: results };
  }

  /**
   * Upload multiple files to the filesystem.
   *
   * @param files - List of [path, content] tuples to upload
   * @returns List of FileUploadResponse objects, one per input file
   */
  async uploadFiles(
    files: Array<[string, Uint8Array]>,
  ): Promise<FileUploadResponse[]> {
    const responses: FileUploadResponse[] = [];

    for (const [filePath, content] of files) {
      try {
        const resolvedPath = this.resolvePath(filePath);
        await this.assertRealPathWithinRoot(resolvedPath, filePath, {
          includeLeaf: true,
        });

        // Ensure parent directory exists
        await fs.mkdir(path.dirname(resolvedPath), { recursive: true });

        // Write file
        await fs.writeFile(resolvedPath, content);
        responses.push({ path: filePath, error: null });
      } catch (e: any) {
        if (e.code === "ENOENT") {
          responses.push({ path: filePath, error: "file_not_found" });
        } else if (e.code === "EACCES") {
          responses.push({ path: filePath, error: "permission_denied" });
        } else if (e.code === "EISDIR") {
          responses.push({ path: filePath, error: "is_directory" });
        } else {
          responses.push({ path: filePath, error: "invalid_path" });
        }
      }
    }

    return responses;
  }

  /**
   * Download multiple files from the filesystem.
   *
   * @param paths - List of file paths to download
   * @returns List of FileDownloadResponse objects, one per input path
   */
  async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    const responses: FileDownloadResponse[] = [];

    for (const filePath of paths) {
      try {
        const resolvedPath = this.resolvePath(filePath);
        await this.assertRealPathWithinRoot(resolvedPath, filePath, {
          includeLeaf: true,
        });
        // O_NONBLOCK keeps the open from blocking on a FIFO with no writer;
        // the regular-file check then refuses FIFOs and devices.
        const fd = await fs.open(
          resolvedPath,
          fsSync.constants.O_RDONLY | (fsSync.constants.O_NONBLOCK ?? 0),
        );
        try {
          const stat = await fd.stat();
          if (!stat.isFile()) {
            responses.push({
              path: filePath,
              content: null,
              error: stat.isDirectory() ? "is_directory" : "file_not_found",
            });
            continue;
          }
          const content = await fd.readFile();
          responses.push({ path: filePath, content, error: null });
        } finally {
          await fd.close();
        }
      } catch (e: any) {
        if (e.code === "ENOENT") {
          responses.push({
            path: filePath,
            content: null,
            error: "file_not_found",
          });
        } else if (e.code === "EACCES") {
          responses.push({
            path: filePath,
            content: null,
            error: "permission_denied",
          });
        } else if (e.code === "EISDIR") {
          responses.push({
            path: filePath,
            content: null,
            error: "is_directory",
          });
        } else {
          responses.push({
            path: filePath,
            content: null,
            error: "invalid_path",
          });
        }
      }
    }

    return responses;
  }
}
