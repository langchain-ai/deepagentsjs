/**
 * BaseSandbox: Abstract base class for sandbox backends with command execution.
 *
 * This class provides default implementations for all SandboxBackendProtocol
 * methods. Concrete implementations only need to implement execute(),
 * uploadFiles(), and downloadFiles().
 *
 * Runtime requirements on the sandbox host:
 * - read, grep: Pure POSIX shell (awk, grep) — works on any Linux including Alpine
 * - write, edit, readRaw: No runtime needed — uses uploadFiles/downloadFiles directly
 * - ls, glob: Pure POSIX shell (find, stat) — works on any Linux including Alpine
 *
 * No Python, Node.js, or other runtime required.
 */

import type {
  DeleteResult,
  EditResult,
  ExecuteOptions,
  ExecuteResponse,
  FileDownloadResponse,
  FileInfo,
  FileUploadResponse,
  GlobResult,
  GrepMatch,
  GrepResult,
  LsResult,
  MaybePromise,
  ReadRawResult,
  ReadResult,
  SandboxBackendProtocolV2,
  WriteResult,
} from "./protocol.js";
import { applyGrepMaxCount } from "./protocol.js";
import {
  getMimeType,
  isTextMimeType,
  normalizeReadPagination,
} from "./utils.js";

/**
 * Shell-quote a string using single quotes (POSIX).
 * Escapes embedded single quotes with the '\'' technique.
 */
function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/**
 * Convert a glob pattern to a path-aware RegExp.
 *
 * Inspired by the just-bash project's glob utilities:
 * - `*`  matches any characters except `/`
 * - `**` matches any characters including `/` (recursive)
 * - `?`  matches a single character except `/`
 * - `[...]` character classes
 */
function globToPathRegex(pattern: string): RegExp {
  let regex = "^";
  let i = 0;

  while (i < pattern.length) {
    const c = pattern[i];

    if (c === "*") {
      if (i + 1 < pattern.length && pattern[i + 1] === "*") {
        // ** (globstar) matches everything including /
        i += 2;
        if (i < pattern.length && pattern[i] === "/") {
          // **/ matches zero or more directory segments
          regex += "(.*/)?";
          i++;
        } else {
          // ** at end matches anything
          regex += ".*";
        }
      } else {
        // * matches anything except /
        regex += "[^/]*";
        i++;
      }
    } else if (c === "?") {
      regex += "[^/]";
      i++;
    } else if (c === "[") {
      // Character class — find closing bracket
      let j = i + 1;
      while (j < pattern.length && pattern[j] !== "]") j++;
      regex += pattern.slice(i, j + 1);
      i = j + 1;
    } else if (
      c === "." ||
      c === "+" ||
      c === "^" ||
      c === "$" ||
      c === "{" ||
      c === "}" ||
      c === "(" ||
      c === ")" ||
      c === "|" ||
      c === "\\"
    ) {
      regex += `\\${c}`;
      i++;
    } else {
      regex += c;
      i++;
    }
  }

  regex += "$";
  return new RegExp(regex);
}

/**
 * Parse a single line of stat/find output in the format: size\tmtime\ttype\tpath
 *
 * The first three tab-delimited fields are always fixed (number, number, string),
 * so we safely take everything after the third tab as the file path — even if the
 * path itself contains tabs.
 *
 * The type field varies by platform / tool:
 * - GNU find -printf %y: single letter "d", "f", "l"
 * - BSD stat -f %Sp: permission strings like "drwxr-xr-x", "-rw-r--r--"
 *
 * The mtime field may be a float (GNU find %T@ → "1234567890.0000000000")
 * or an integer (BSD stat %m → "1234567890"); parseInt handles both.
 */
function parseStatLine(
  line: string,
): { size: number; mtime: number; isDir: boolean; fullPath: string } | null {
  const firstTab = line.indexOf("\t");
  if (firstTab === -1) return null;

  const secondTab = line.indexOf("\t", firstTab + 1);
  if (secondTab === -1) return null;

  const thirdTab = line.indexOf("\t", secondTab + 1);
  if (thirdTab === -1) return null;

  const size = parseInt(line.slice(0, firstTab), 10);
  const mtime = parseInt(line.slice(firstTab + 1, secondTab), 10);
  const fileType = line.slice(secondTab + 1, thirdTab);
  const fullPath = line.slice(thirdTab + 1);

  if (isNaN(size) || isNaN(mtime)) return null;

  return {
    size,
    mtime,
    // GNU find %y outputs "d"; BSD stat %Sp outputs "drwxr-xr-x"
    isDir:
      fileType === "d" || fileType === "directory" || fileType.startsWith("d"),
    fullPath,
  };
}

/**
 * BusyBox/Alpine fallback script for stat -c.
 *
 * Determines file type with POSIX test builtins, then uses stat -c
 * (supported by both GNU coreutils and BusyBox) for size and mtime.
 * printf handles tab-delimited output formatting.
 */
const STAT_C_SCRIPT =
  "for f; do " +
  'if [ -d "$f" ]; then t=d; elif [ -L "$f" ]; then t=l; else t=f; fi; ' +
  'sz=$(stat -c %s "$f" 2>/dev/null) || continue; ' +
  'mt=$(stat -c %Y "$f" 2>/dev/null) || continue; ' +
  'printf "%s\\t%s\\t%s\\t%s\\n" "$sz" "$mt" "$t" "$f"; ' +
  "done";

/**
 * Shell command for listing directory contents with metadata.
 *
 * Detects the environment at runtime with three-way probing:
 * 1. GNU find (full Linux): uses built-in `-printf` (most efficient)
 * 2. BusyBox / Alpine: uses `find -exec sh -c` with `stat -c` fallback
 * 3. BSD / macOS: uses `find -exec stat -f`
 *
 * Output format per line: size\tmtime\ttype\tpath
 */
function buildLsCommand(dirPath: string): string {
  const quotedPath = shellQuote(dirPath);
  const findBase = `find -L ${quotedPath} -maxdepth 1 -not -path ${quotedPath}`;
  return (
    `if find /dev/null -maxdepth 0 -printf '' 2>/dev/null; then ` +
    `${findBase} -printf '%s\\t%T@\\t%y\\t%p\\n' 2>/dev/null; ` +
    `elif stat -c %s /dev/null >/dev/null 2>&1; then ` +
    `${findBase} -exec sh -c '${STAT_C_SCRIPT}' _ {} +; ` +
    `else ` +
    `${findBase} -exec stat -f '%z\t%m\t%Sp\t%N' {} + 2>/dev/null; ` +
    `fi || true`
  );
}

/**
 * Soft cap on recursive find lines for sandbox glob.
 *
 * Glob currently lists every path under the search root via `find`, then filters
 * in-process. Without a bound, a root-path recursive glob can stream the whole
 * container rootfs (and, with `-L`, loop through proc pid root symlinks) into
 * the host heap and OOM the runtime. Cap the listing; callers mark truncated
 * when the cap is hit.
 */
const MAX_GLOB_FIND_LINES = 50_000;

/**
 * Shell command for listing files recursively with metadata.
 * Same three-way detection as buildLsCommand (GNU -printf / stat -c / BSD stat -f).
 *
 * Prunes virtual filesystems (`/proc`, `/sys`, `/dev`, `/run`) so `find -L`
 * cannot follow proc pid root symlinks back into `/` and loop forever. Caps
 * stdout so the host process that buffers `execute()` never materializes an
 * unbounded listing.
 *
 * Output format per line: size\tmtime\ttype\tpath
 */
function buildFindCommand(searchPath: string): string {
  const quotedPath = shellQuote(searchPath);
  // Absolute + search-relative prunes: -L can leave the search tree via
  // symlinks into /proc before the relative prune would apply.
  const prune =
    `\\( -path /proc -o -path /sys -o -path /dev -o -path /run ` +
    `-o -path ${quotedPath}/proc -o -path ${quotedPath}/sys ` +
    `-o -path ${quotedPath}/dev -o -path ${quotedPath}/run \\) -prune`;
  const findBase = `find -L ${quotedPath} ${prune} -o -not -path ${quotedPath}`;
  const listing =
    `if find /dev/null -maxdepth 0 -printf '' 2>/dev/null; then ` +
    `${findBase} -printf '%s\\t%T@\\t%y\\t%p\\n' 2>/dev/null; ` +
    `elif stat -c %s /dev/null >/dev/null 2>&1; then ` +
    `${findBase} -exec sh -c '${STAT_C_SCRIPT}' _ {} +; ` +
    `else ` +
    `${findBase} -exec stat -f '%z\t%m\t%Sp\t%N' {} + 2>/dev/null; ` +
    `fi || true`;
  // Request one past the soft cap so glob() can detect truncation.
  return `{ ${listing}; } | head -n ${MAX_GLOB_FIND_LINES + 1}`;
}

const READ_METADATA_PREFIX = "__DEEPAGENTS_READ_METADATA__";

/**
 * Pure POSIX shell command for reading files with line numbers.
 * Uses awk for line numbering with offset/limit — works on any Linux including Alpine.
 */
function buildReadCommand(
  filePath: string,
  offset: number,
  limit: number,
): string {
  const quotedPath = shellQuote(filePath);
  // Coerce offset and limit to safe non-negative integers.
  const safeOffset =
    Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  const safeLimit =
    Number.isFinite(limit) && limit > 0
      ? Math.min(Math.floor(limit), 999_999_999)
      : 999_999_999;
  // awk NR is 1-based, our offset is 0-based
  const start = safeOffset + 1;
  const end = safeOffset + safeLimit;

  return [
    `if [ ! -f ${quotedPath} ]; then echo "Error: File not found"; exit 1; fi`,
    `if [ ! -s ${quotedPath} ]; then echo "System reminder: File exists but has empty contents"; exit 0; fi`,
    `awk 'NR >= ${start} && NR <= ${end} { printf "%6d\\t%s\\n", NR, $0 } END { printf "${READ_METADATA_PREFIX}\\t%d\\n", NR }' ${quotedPath}`,
  ].join("; ");
}

function parseReadOutput(
  output: string,
  offset: number,
  limit: number,
): ReadResult {
  const rows = output.split("\n");
  let metadataIndex = -1;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].startsWith(`${READ_METADATA_PREFIX}\t`)) {
      metadataIndex = index;
      break;
    }
  }
  if (metadataIndex === -1) {
    return { content: output };
  }

  const totalLines = Number(
    rows[metadataIndex].slice(READ_METADATA_PREFIX.length + 1),
  );
  if (!Number.isSafeInteger(totalLines) || totalLines < 0) {
    return { content: output };
  }

  const contentRows = rows.slice(0, metadataIndex);
  const content = contentRows.length > 0 ? `${contentRows.join("\n")}\n` : "";
  const startOffset = Math.floor(offset);
  const endOffset = Math.min(startOffset + Math.floor(limit), totalLines);
  if (startOffset >= totalLines || endOffset <= startOffset) {
    return { content };
  }

  return {
    content,
    totalLines,
    startLine: startOffset + 1,
    endLine: endOffset,
    nextOffset: endOffset < totalLines ? endOffset : undefined,
  };
}

/**
 * Build a grep command for literal (fixed-string) search.
 * Uses grep -rHnF for recursive, with-filename, with-line-number, fixed-string search.
 *
 * When a glob pattern is provided, uses `find -name GLOB -exec grep` instead of
 * `grep --include=GLOB` for universal compatibility (BusyBox grep lacks --include).
 *
 * @param pattern - Literal string to search for (NOT regex).
 * @param searchPath - Base path to search in.
 * @param globPattern - Optional glob pattern to filter files.
 * @param ignoreCase - Match the pattern case-insensitively (`grep -i`).
 */
function buildGrepCommand(
  pattern: string,
  searchPath: string,
  globPattern: string | null,
  ignoreCase: boolean,
): string {
  const patternEscaped = shellQuote(pattern);
  const searchPathQuoted = shellQuote(searchPath);
  const flags = ignoreCase ? "HnFi" : "HnF";

  if (globPattern) {
    // Use find + grep for BusyBox compatibility (BusyBox grep lacks --include)
    const globEscaped = shellQuote(globPattern);
    return `find -L ${searchPathQuoted} -type f -name ${globEscaped} -exec grep -${flags} -e ${patternEscaped} {} + 2>/dev/null || true`;
  }

  return `grep -r${flags} -e ${patternEscaped} ${searchPathQuoted} 2>/dev/null || true`;
}

/**
 * Base sandbox implementation with execute() as the only abstract method.
 *
 * This class provides default implementations for all SandboxBackendProtocol
 * methods using shell commands executed via execute(). Concrete implementations
 * only need to implement execute(), uploadFiles(), and downloadFiles().
 *
 * All shell commands use pure POSIX utilities (awk, grep, find, stat) that are
 * available on any Linux including Alpine/busybox. No Python, Node.js, or
 * other runtime is required on the sandbox host.
 */
export abstract class BaseSandbox implements SandboxBackendProtocolV2 {
  /** Unique identifier for the sandbox backend */
  abstract readonly id: string;

  /**
   * True while `grep` is the built-in implementation. Subclasses that override
   * `grep` must handle `options.ignoreCase` and override this to opt in.
   */
  get supportsGrepIgnoreCase(): boolean {
    return this.grep === BaseSandbox.prototype.grep;
  }

  /**
   * Execute a command in the sandbox.
   * This is the only method concrete implementations must provide.
   *
   * @param command - Full shell command string to execute
   * @param options - Optional per-call options such as `timeout` in seconds
   */
  abstract execute(
    command: string,
    options?: ExecuteOptions,
  ): MaybePromise<ExecuteResponse>;

  /**
   * Upload multiple files to the sandbox.
   * Implementations must support partial success.
   */
  abstract uploadFiles(
    files: Array<[string, Uint8Array]>,
  ): MaybePromise<FileUploadResponse[]>;

  /**
   * Download multiple files from the sandbox.
   * Implementations must support partial success.
   */
  abstract downloadFiles(paths: string[]): MaybePromise<FileDownloadResponse[]>;

  /**
   * List files and directories in the specified directory (non-recursive).
   *
   * Uses pure POSIX shell (find + stat) via execute() — works on any Linux
   * including Alpine. No Python or Node.js needed.
   *
   * @param path - Absolute path to directory
   * @returns LsResult with list of FileInfo objects on success or error on failure.
   */
  async ls(path: string): Promise<LsResult> {
    const command = buildLsCommand(path);
    const result = await this.execute(command);

    const infos: FileInfo[] = [];
    const lines = result.output.trim().split("\n").filter(Boolean);

    for (const line of lines) {
      const parsed = parseStatLine(line);
      if (!parsed) continue;

      infos.push({
        path: parsed.isDir ? parsed.fullPath + "/" : parsed.fullPath,
        is_dir: parsed.isDir,
        size: parsed.size,
        modified_at: new Date(parsed.mtime * 1000).toISOString(),
      });
    }

    return { files: infos };
  }

  /**
   * Read file content with line numbers.
   *
   * Uses pure POSIX shell (awk) via execute() — only the requested slice
   * is returned over the wire, making this efficient for large files.
   * Works on any Linux including Alpine (no Python or Node.js needed).
   *
   * @param filePath - Absolute file path
   * @param offset - Line offset to start reading from (0-indexed)
   * @param limit - Maximum number of lines to read
   * @returns Formatted file content with line numbers, or error message
   */
  async read(
    filePath: string,
    offset: number = 0,
    limit: number = 500,
  ): Promise<ReadResult> {
    const mimeType = getMimeType(filePath);

    // for binary, download full file and return as Uint8Array
    if (!isTextMimeType(mimeType)) {
      const results = await this.downloadFiles([filePath]);
      if (results[0].error || !results[0].content) {
        return { error: `File '${filePath}' not found` };
      }

      return { content: results[0].content, mimeType };
    }

    const { offset: normalizedOffset, limit: normalizedLimit } =
      normalizeReadPagination(offset, limit);

    // limit=0 means return nothing
    if (normalizedLimit === 0) return { content: "", mimeType };

    const command = buildReadCommand(
      filePath,
      normalizedOffset,
      normalizedLimit,
    );
    const result = await this.execute(command);

    if (result.exitCode !== 0) {
      return { error: `File '${filePath}' not found` };
    }

    const parsed = parseReadOutput(
      result.output,
      normalizedOffset,
      normalizedLimit,
    );
    return {
      ...(result.truncated ? { content: parsed.content } : parsed),
      mimeType,
    };
  }

  /**
   * Read file content as raw FileData.
   *
   * Uses downloadFiles() directly — no runtime needed on the sandbox host.
   *
   * @param filePath - Absolute file path
   * @returns ReadRawResult with raw file data on success or error on failure
   */
  async readRaw(filePath: string): Promise<ReadRawResult> {
    const results = await this.downloadFiles([filePath]);
    if (results[0].error || !results[0].content) {
      return { error: `File '${filePath}' not found` };
    }

    const now = new Date().toISOString();
    const mimeType = getMimeType(filePath);

    // Binary: store as Uint8Array
    if (!isTextMimeType(mimeType)) {
      return {
        data: {
          content: results[0].content,
          mimeType,
          created_at: now,
          modified_at: now,
        },
      };
    }

    // Text: store as string (v2 format)
    return {
      data: {
        content: new TextDecoder().decode(results[0].content),
        mimeType,
        created_at: now,
        modified_at: now,
      },
    };
  }

  /**
   * Search for a literal text pattern in files using grep.
   *
   * @param pattern - Literal string to search for (NOT regex).
   * @param path - Directory or file path to search in.
   * @param glob - Optional glob pattern to filter which files to search.
   * @param options.ignoreCase - Match the pattern case-insensitively.
   * @returns List of GrepMatch dicts containing path, line number, and matched text.
   */
  async grep(
    pattern: string,
    path: string = "/",
    glob: string | null = null,
    maxCount: number | null = null,
    options: { ignoreCase?: boolean } = {},
  ): Promise<GrepResult> {
    const command = buildGrepCommand(
      pattern,
      path,
      glob,
      options.ignoreCase === true,
    );
    const result = await this.execute(command);

    const output = result.output.trim();
    if (!output) {
      return { matches: [] };
    }

    // Parse grep output format: path:line_number:text
    const matches: GrepMatch[] = [];
    for (const line of output.split("\n")) {
      const parts = line.split(":");
      if (parts.length >= 3) {
        const filePath = parts[0];

        // Skip binary files
        const mimeType = getMimeType(filePath);
        if (!isTextMimeType(mimeType)) {
          continue;
        }

        const lineNum = parseInt(parts[1], 10);
        if (!isNaN(lineNum)) {
          matches.push({
            path: filePath,
            line: lineNum,
            text: parts.slice(2).join(":"),
          });
        }
      }
    }

    return applyGrepMaxCount({ result: { matches }, maxCount });
  }

  /**
   * Structured glob matching returning FileInfo objects.
   *
   * Uses pure POSIX shell (find + stat) via execute() to list all files,
   * then applies glob-to-regex matching in TypeScript. No Python or Node.js
   * needed on the sandbox host.
   *
   * Glob patterns are matched against paths relative to the search base, and
   * results carry absolute paths:
   * - `*`  matches any characters except `/`
   * - `**` matches any characters including `/` (recursive)
   * - `?`  matches a single character except `/`
   * - `[...]` character classes
   */
  async glob(pattern: string, path: string = "/"): Promise<GlobResult> {
    const command = buildFindCommand(path);
    const result = await this.execute(command);

    const regex = globToPathRegex(pattern);
    const infos: FileInfo[] = [];
    const lines = result.output.trim().split("\n").filter(Boolean);
    // execute() can cut output before the shell reaches the soft cap, so the
    // backend's own flag has to be folded in or a partial listing looks complete.
    const overCap = lines.length > MAX_GLOB_FIND_LINES;
    const truncated = overCap || result.truncated === true;
    const limited = overCap ? lines.slice(0, MAX_GLOB_FIND_LINES) : lines;

    // Normalise base path (strip trailing /)
    const basePath = path.endsWith("/") ? path.slice(0, -1) : path;

    for (const line of limited) {
      const parsed = parseStatLine(line);
      if (!parsed) continue;

      // Compute path relative to the search base
      const relPath = parsed.fullPath.startsWith(basePath + "/")
        ? parsed.fullPath.slice(basePath.length + 1)
        : parsed.fullPath;

      if (regex.test(relPath)) {
        infos.push({
          // Absolute, like ls and grep: permission rules only apply to
          // absolute paths.
          path: parsed.fullPath,
          is_dir: parsed.isDir,
          size: parsed.size,
          modified_at: new Date(parsed.mtime * 1000).toISOString(),
        });
      }
    }

    return { files: infos, truncated };
  }

  /**
   * Write content to a file, creating it or overwriting it if it already exists.
   *
   * Uses uploadFiles() to write. No runtime needed on the sandbox host.
   */
  async write(filePath: string, content: string): Promise<WriteResult> {
    const mimeType = getMimeType(filePath);
    let fileContent: Uint8Array;

    if (isTextMimeType(mimeType)) {
      fileContent = new TextEncoder().encode(content);
    } else {
      fileContent = Buffer.from(content, "base64");
    }

    const results = await this.uploadFiles([[filePath, fileContent]]);

    if (results[0].error) {
      return {
        error: `Failed to write to ${filePath}: ${results[0].error}`,
      };
    }

    return { path: filePath, filesUpdate: null };
  }

  /**
   * Delete a file or directory from the sandbox via a server-side `rm`.
   *
   * Runs `test -e || test -L` first: a path that does not exist (and is not a
   * broken symlink) returns a not-found error, matching the contract of
   * `FilesystemBackend` and `StateBackend`. Because a shell `test` has no error
   * channel, a non-zero probe conflates "absent" with "unstattable" (e.g. an
   * unsearchable parent directory); an unknown exit code is not treated as
   * absent and falls through to the delete.
   *
   * Uses `rm -rf`, so directories are removed recursively along with their
   * contents. A non-zero `rm` exit (e.g. a permission error) is reported as a
   * failure.
   */
  async delete(filePath: string): Promise<DeleteResult> {
    // shellQuote only neutralizes shell metacharacters so the path is passed to
    // `rm` as a single literal argument. It is NOT a security boundary: it does
    // not confine the deletion to any sandbox root. Whatever the sandbox shell
    // can reach, this can delete.
    const quoted = shellQuote(filePath);
    const exists = await this.execute(`test -e ${quoted} || test -L ${quoted}`);
    // Only a definite non-zero probe means the path is absent. A null/unknown
    // exit code is not treated as not-found — fall through to `rm`.
    if (exists.exitCode !== null && exists.exitCode !== 0) {
      return { error: `Error: '${filePath}' not found` };
    }

    const result = await this.execute(`rm -rf ${quoted}`);
    if (result.exitCode === 0) {
      return { path: filePath, filesUpdate: null };
    }
    return {
      error: `Error deleting file '${filePath}': ${
        result.output.trim() || "unknown error"
      }`,
    };
  }

  /**
   * Edit a file by replacing string occurrences.
   *
   * Uses downloadFiles() to read, performs string replacement in TypeScript,
   * then uploadFiles() to write back. No runtime needed on the sandbox host.
   *
   * Memory-conscious: releases intermediate references early so the GC can
   * reclaim buffers before the next large allocation is made.
   */
  async edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll: boolean = false,
  ): Promise<EditResult> {
    const results = await this.downloadFiles([filePath]);
    if (results[0].error || !results[0].content) {
      return { error: `Error: File '${filePath}' not found` };
    }

    const text = new TextDecoder().decode(results[0].content);
    results[0].content = null as unknown as Uint8Array;

    /**
     * are we editing an empty file?
     */
    if (oldString.length === 0) {
      /**
       * if the file is not empty, we cannot edit it with an empty oldString
       */
      if (text.length !== 0) {
        return {
          error: "oldString must not be empty unless the file is empty",
        };
      }
      /**
       * if the newString is empty, we can just return the file as is
       */
      if (newString.length === 0) {
        return { path: filePath, filesUpdate: null, occurrences: 0 };
      }

      /**
       * if the newString is not empty, we can edit the file
       */
      const encoded = new TextEncoder().encode(newString);
      const uploadResults = await this.uploadFiles([[filePath, encoded]]);
      /**
       * if the upload fails, we return an error
       */
      if (uploadResults[0].error) {
        return {
          error: `Failed to write edited file '${filePath}': ${uploadResults[0].error}`,
        };
      }
      return { path: filePath, filesUpdate: null, occurrences: 1 };
    }

    const firstIdx = text.indexOf(oldString);
    if (firstIdx === -1) {
      return { error: `String not found in file '${filePath}'` };
    }

    if (oldString === newString) {
      return { path: filePath, filesUpdate: null, occurrences: 1 };
    }

    let newText: string;
    let count: number;

    if (replaceAll) {
      newText = text.replaceAll(oldString, newString);
      /**
       * Derive count from the length delta to avoid a separate O(n) counting pass
       */
      const lenDiff = oldString.length - newString.length;
      if (lenDiff !== 0) {
        count = (text.length - newText.length) / lenDiff;
      } else {
        /**
         * Lengths are equal — count via indexOf (we already found the first)
         */
        count = 1;
        let pos = firstIdx + oldString.length;
        while (pos <= text.length) {
          const idx = text.indexOf(oldString, pos);
          if (idx === -1) break;
          count++;
          pos = idx + oldString.length;
        }
      }
    } else {
      const secondIdx = text.indexOf(oldString, firstIdx + oldString.length);
      if (secondIdx !== -1) {
        return {
          error: `Multiple occurrences found in '${filePath}'. Use replaceAll=true to replace all.`,
        };
      }
      count = 1;
      /**
       * Build result from the known index — avoids a redundant search by .replace()
       */
      newText =
        text.slice(0, firstIdx) +
        newString +
        text.slice(firstIdx + oldString.length);
    }

    const encoded = new TextEncoder().encode(newText);
    const uploadResults = await this.uploadFiles([[filePath, encoded]]);

    if (uploadResults[0].error) {
      return {
        error: `Failed to write edited file '${filePath}': ${uploadResults[0].error}`,
      };
    }

    return { path: filePath, filesUpdate: null, occurrences: count };
  }
}
