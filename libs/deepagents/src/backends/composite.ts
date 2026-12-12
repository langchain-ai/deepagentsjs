/**
 * CompositeBackend: Route operations to different backends based on path prefix.
 */

import micromatch from "micromatch";
import type {
  AnyBackendProtocol,
  BackendProtocolV2,
  DeleteResult,
  EditResult,
  ExecuteResponse,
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
import {
  applyGrepMaxCount,
  isSandboxBackend,
  isSandboxProtocol,
} from "./protocol.js";
import { adaptBackendProtocol, adaptSandboxProtocol } from "./utils.js";
import { getRealpath, setRealpath } from "./realpath.js";
import { getPin, setPin, type AuthorizeFn, type PinOptions } from "./pin.js";

/** Drop `ignoreCase` for a backend that doesn't support it. */
function grepOptionsFor(
  backend: BackendProtocolV2,
  options: { ignoreCase?: boolean } | undefined,
): { ignoreCase?: boolean } | undefined {
  return backend.supportsGrepIgnoreCase === true ? options : undefined;
}

/**
 * Backend that routes file operations to different backends based on path prefix.
 *
 * This enables hybrid storage strategies like:
 * - `/memories/` → StoreBackend (persistent, cross-thread)
 * - Everything else → StateBackend (ephemeral, per-thread)
 *
 * The CompositeBackend handles path prefix stripping/re-adding transparently.
 */
export class CompositeBackend implements BackendProtocolV2 {
  private default: BackendProtocolV2;
  private routes: Record<string, BackendProtocolV2>;
  private sortedRoutes: Array<[string, BackendProtocolV2]>;

  constructor(
    defaultBackend: AnyBackendProtocol,
    routes: Record<string, AnyBackendProtocol>,
  ) {
    // Check if default backend is a sandbox and adapt accordingly
    this.default = isSandboxProtocol(defaultBackend)
      ? adaptSandboxProtocol(defaultBackend)
      : adaptBackendProtocol(defaultBackend);

    // Adapt route backends, normalizing prefixes to a trailing slash so matching is on path-segment boundaries ("/foo" must not capture "/foobar.txt").
    this.routes = Object.fromEntries(
      Object.entries(routes).map(([k, v]) => [
        k.endsWith("/") ? k : `${k}/`,
        isSandboxProtocol(v)
          ? adaptSandboxProtocol(v)
          : adaptBackendProtocol(v),
      ]),
    );

    // Sort routes by length (longest first) for correct prefix matching
    this.sortedRoutes = Object.entries(this.routes).sort(
      (a, b) => b[0].length - a[0].length,
    );

    setRealpath(this, (path) => this.resolveRealPath(path));
    setPin(this, (path, options, authorize, operation) =>
      this.runPinned(path, options, authorize, operation),
    );
  }

  /** Delegates to default backend's id if it is a sandbox, otherwise empty string. */
  get id(): string {
    return isSandboxBackend(this.default) ? this.default.id : "";
  }

  readonly supportsGrepIgnoreCase = true;

  /** Route prefixes registered on this backend, normalized to a trailing slash (e.g. `["/workspace/"]`). */
  get routePrefixes(): string[] {
    return Object.keys(this.routes);
  }

  /**
   * Type guard — returns true if `backend` is a {@link CompositeBackend}.
   *
   * Uses duck-typing on `routePrefixes` so it works across module boundaries
   * where `instanceof` may fail.
   */
  static isInstance(backend: unknown): backend is CompositeBackend {
    return (
      typeof backend === "object" &&
      backend !== null &&
      Array.isArray((backend as Record<string, unknown>).routePrefixes)
    );
  }

  /**
   * Returns the backend for `path`, with the matched prefix stripped (`/foo` → `/`).
   * Routes match on path-segment boundaries: `/foo` matches `/foo/bar` but not `/foobar`.
   */
  resolveBackendForPath(path: string): [BackendProtocolV2, string] {
    return this.getBackendAndKey(path);
  }

  /**
   * Resolve symlinks via the backend that owns `path`, re-adding the route
   * prefix. Returns `path` unchanged when that backend has no realpath hook.
   */
  private async resolveRealPath(path: string): Promise<string> {
    for (const [routePrefix, backend] of this.sortedRoutes) {
      if (this.isPathWithinRoute(path, routePrefix)) {
        const realpath = getRealpath(backend);
        if (realpath === undefined) {
          return path;
        }
        const suffix = path.substring(routePrefix.length);
        const resolved = await realpath(suffix ? "/" + suffix : "/");
        return routePrefix.slice(0, -1) + resolved;
      }
    }
    const realpath = getRealpath(this.default);
    return realpath === undefined ? path : await realpath(path);
  }

  /**
   * Pin via the backend that owns `path`, re-adding the route prefix to the
   * real path it authorizes. Runs `operation` unpinned when that backend has
   * no pin hook.
   */
  private runPinned<T extends { error?: string }>(
    path: string,
    options: PinOptions,
    authorize: AuthorizeFn,
    operation: () => Promise<T>,
  ): Promise<T | { error: string }> {
    for (const [routePrefix, backend] of this.sortedRoutes) {
      if (this.isPathWithinRoute(path, routePrefix)) {
        const pin = getPin(backend);
        if (pin === undefined) {
          return operation();
        }
        const prefix = routePrefix.slice(0, -1);
        const suffix = path.substring(routePrefix.length);
        return pin(
          suffix ? "/" + suffix : "/",
          options,
          (realPath) => authorize(prefix + realPath),
          operation,
        );
      }
    }
    const pin = getPin(this.default);
    return pin === undefined
      ? operation()
      : pin(path, options, authorize, operation);
  }

  /**
   * Determine which backend handles this key and strip prefix.
   *
   * @param key - Original file path
   * @returns Tuple of [backend, stripped_key] where stripped_key has the route
   *          prefix removed (but keeps leading slash).
   */
  private getBackendAndKey(key: string): [BackendProtocolV2, string] {
    // Check routes in order of length (longest first)
    for (const [prefix, backend] of this.sortedRoutes) {
      if (key === prefix.slice(0, -1) || key.startsWith(prefix)) {
        // Strip full prefix and ensure a leading slash remains
        // e.g., "/memories/notes.txt" → "/notes.txt"; "/memories/" → "/"
        const suffix = key.substring(prefix.length);
        const strippedKey = suffix ? "/" + suffix : "/";
        return [backend, strippedKey];
      }
    }

    return [this.default, key];
  }

  /**
   * Returns true when `path` points at `routePrefix` or its descendants.
   */
  private isPathWithinRoute(path: string, routePrefix: string): boolean {
    const normalizedRoute = routePrefix.endsWith("/")
      ? routePrefix
      : `${routePrefix}/`;
    const routeRoot = normalizedRoute.slice(0, -1);
    return path === routeRoot || path.startsWith(normalizedRoute);
  }

  /**
   * Returns true when `routePrefix` is inside `path` (or equal to it).
   *
   * Examples:
   * - path `/` includes all routes
   * - path `/workspace` includes route `/workspace/memories/`
   * - path `/workspace` excludes route `/skills/`
   */
  private isRouteUnderPath(routePrefix: string, path: string): boolean {
    if (path === "/") {
      return true;
    }

    const normalizedPath = path.endsWith("/") ? path : `${path}/`;
    const normalizedRoute = routePrefix.endsWith("/")
      ? routePrefix
      : `${routePrefix}/`;
    return normalizedRoute.startsWith(normalizedPath);
  }

  /**
   * List files and directories in the specified directory (non-recursive).
   *
   * @param path - Absolute path to directory
   * @returns LsResult with list of FileInfo objects (with route prefixes added) on success or error on failure.
   *          Directories have a trailing / in their path and is_dir=true.
   */
  async ls(path: string): Promise<LsResult> {
    // Check if path matches a specific route
    for (const [routePrefix, backend] of this.sortedRoutes) {
      if (this.isPathWithinRoute(path, routePrefix)) {
        // Query only the matching routed backend
        const suffix = path.substring(routePrefix.length);
        const searchPath = suffix ? "/" + suffix : "/";
        const result = await backend.ls(searchPath);

        if (result.error) {
          return result;
        }

        // Add route prefix back to paths
        const prefixed: FileInfo[] = [];
        for (const fi of result.files || []) {
          prefixed.push({
            ...fi,
            path: routePrefix.slice(0, -1) + fi.path,
          });
        }
        return { files: prefixed };
      }
    }

    // At root, aggregate default and all routed backends
    if (path === "/") {
      const results: FileInfo[] = [];
      const defaultResult = await this.default.ls(path);

      if (defaultResult.error) {
        return defaultResult;
      }

      // Loop instead of spread: push(...files) passes each entry as a
      // separate argument and overflows the call stack on huge listings.
      for (const fi of defaultResult.files || []) {
        results.push(fi);
      }

      // Add the route itself as a directory (e.g., /memories/)
      for (const [routePrefix] of this.sortedRoutes) {
        results.push({
          path: routePrefix,
          is_dir: true,
          size: 0,
          modified_at: "",
        });
      }

      results.sort((a, b) => a.path.localeCompare(b.path));
      return { files: results };
    }

    // Path doesn't match a route: query only default backend
    return await this.default.ls(path);
  }

  /**
   * Read file content, routing to appropriate backend.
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
    const [backend, strippedKey] = this.getBackendAndKey(filePath);
    return await backend.read(strippedKey, offset, limit);
  }

  /**
   * Read file content as raw FileData.
   *
   * @param filePath - Absolute file path
   * @returns ReadRawResult with raw file data on success or error on failure
   */
  async readRaw(filePath: string): Promise<ReadRawResult> {
    const [backend, strippedKey] = this.getBackendAndKey(filePath);
    return await backend.readRaw(strippedKey);
  }

  /**
   * Structured search results or error string for invalid input.
   *
   * @param maxCount - Optional total cap on returned matches across all routed
   *                   backends. When the cap is reached, remaining routes are
   *                   short-circuited and the result is flagged `truncated: true`.
   * @param options.ignoreCase - Forwarded to backends that support it; others
   *                             search case-sensitively.
   */
  async grep(
    pattern: string,
    path: string | null = "/",
    glob: string | null = null,
    maxCount: number | null = null,
    options?: { ignoreCase?: boolean },
  ): Promise<GrepResult> {
    const searchPath = path || "/";

    // If path targets a specific route, search only that backend
    for (const [routePrefix, backend] of this.sortedRoutes) {
      if (this.isPathWithinRoute(searchPath, routePrefix)) {
        const routeSearchPath = searchPath.substring(routePrefix.length - 1);
        const raw = await backend.grep(
          pattern,
          routeSearchPath || "/",
          glob,
          maxCount,
          grepOptionsFor(backend, options),
        );

        if (raw.error) {
          return raw;
        }

        // Add route prefix back
        const matches = (raw.matches || []).map((m) => ({
          ...m,
          path: routePrefix.slice(0, -1) + m.path,
        }));
        return applyGrepMaxCount({
          result: { matches, truncated: raw.truncated },
          maxCount,
        });
      }
    }

    // Otherwise, search default and routed backends mounted inside this path
    const allMatches: GrepMatch[] = [];
    let truncated = false;
    const rawDefault = await this.default.grep(
      pattern,
      searchPath,
      glob,
      maxCount,
      grepOptionsFor(this.default, options),
    );

    if (rawDefault.error) {
      return rawDefault;
    }

    for (const m of rawDefault.matches || []) {
      allMatches.push(m);
    }
    truncated = truncated || rawDefault.truncated === true;

    // Search only routes that are descendants of the requested path
    for (const [routePrefix, backend] of Object.entries(this.routes)) {
      if (!this.isRouteUnderPath(routePrefix, searchPath)) {
        continue;
      }

      const remaining =
        maxCount == null ? null : Math.max(maxCount - allMatches.length, 0);
      if (remaining === 0) {
        truncated = true;
        break;
      }

      const raw = await backend.grep(
        pattern,
        "/",
        glob,
        remaining,
        grepOptionsFor(backend, options),
      );

      if (raw.error) {
        return raw;
      }

      // Add route prefix back
      for (const m of raw.matches || []) {
        allMatches.push({ ...m, path: routePrefix.slice(0, -1) + m.path });
      }
      truncated = truncated || raw.truncated === true;
    }

    return applyGrepMaxCount({
      result: { matches: allMatches, truncated },
      maxCount,
    });
  }

  /**
   * Structured glob matching returning FileInfo objects.
   */
  async glob(pattern: string, path: string = "/"): Promise<GlobResult> {
    const results: FileInfo[] = [];

    // Route based on path, not pattern
    for (const [routePrefix, backend] of this.sortedRoutes) {
      if (this.isPathWithinRoute(path, routePrefix)) {
        const searchPath = path.substring(routePrefix.length - 1);
        const result = await backend.glob(pattern, searchPath || "/");

        if (result.error) {
          return result;
        }

        // Add route prefix back
        const files = (result.files || []).map((fi) => ({
          ...fi,
          path: routePrefix.slice(0, -1) + fi.path,
        }));
        return { files, truncated: result.truncated };
      }
    }

    // Path doesn't match any specific route - search default and route descendants
    const defaultResult = await this.default.glob(pattern, path);
    if (defaultResult.error) {
      return defaultResult;
    }

    for (const fi of defaultResult.files || []) {
      results.push(fi);
    }
    let truncated = defaultResult.truncated === true;

    for (const [routePrefix, backend] of Object.entries(this.routes)) {
      if (!this.isRouteUnderPath(routePrefix, path)) {
        continue;
      }

      const result = await this.globMount(routePrefix, backend, pattern, path);
      if (result.error) {
        continue; // Skip backends that error
      }
      for (const fi of result.files || []) {
        results.push({ ...fi, path: routePrefix.slice(0, -1) + fi.path });
      }
      truncated = truncated || result.truncated === true;
    }

    // Deterministic ordering
    results.sort((a, b) => a.path.localeCompare(b.path));
    return { files: results, truncated };
  }

  /**
   * Glob a mounted backend for a pattern written relative to `path`, a
   * directory above the mount.
   *
   * The pattern describes paths relative to `path`, but the mounted backend
   * matches relative to its own root, so the mount's directory prefix has to be
   * taken out of the pattern (or put into the candidates) first. Results are in
   * the mount's own coordinates.
   */
  private async globMount(
    routePrefix: string,
    backend: BackendProtocolV2,
    pattern: string,
    path: string,
  ): Promise<GlobResult> {
    const normalizedPath = path.endsWith("/") ? path : `${path}/`;
    const relativeRoute = routePrefix.substring(normalizedPath.length);
    const bare = pattern.startsWith("/") ? pattern.substring(1) : pattern;

    // A leading `**` absorbs the route prefix, so the pattern means the same
    // thing inside the mount.
    if (bare === "**" || bare.startsWith("**/")) {
      return await backend.glob(pattern, "/");
    }

    // The pattern spells out the route: what follows is the mount's pattern.
    if (bare.length > relativeRoute.length && bare.startsWith(relativeRoute)) {
      return await backend.glob(bare.substring(relativeRoute.length), "/");
    }

    // A pattern with no separator has always been applied at the mount's root
    // (`glob("*.md", "/")` finds `/memories/notes.md`); keep that.
    if (!bare.includes("/")) {
      return await backend.glob(pattern, "/");
    }

    // Anything else (`mem*/*.txt`, `{a,b}/*.txt`): list the mount and match
    // each file by its path relative to `path`.
    const all = await backend.glob("**", "/");
    if (all.error) {
      return all;
    }
    const files = (all.files || []).filter((fi) =>
      micromatch.isMatch(relativeRoute + fi.path.replace(/^\//, ""), bare, {
        dot: true,
        nobrace: false,
      }),
    );
    return { files, truncated: all.truncated };
  }

  /**
   * Write content to a file, routing to appropriate backend.
   *
   * @param filePath - Absolute file path
   * @param content - File content as string
   * @returns WriteResult with path or error
   */
  async write(filePath: string, content: string): Promise<WriteResult> {
    const [backend, strippedKey] = this.getBackendAndKey(filePath);
    return await backend.write(strippedKey, content);
  }

  /**
   * Add a route prefix back to state deletion updates.
   */
  private prefixDeleteFilesUpdate(
    filesUpdate: Record<string, null>,
    routePrefix: string,
  ): Record<string, null> {
    const routeRoot = routePrefix.slice(0, -1);
    return Object.fromEntries(
      Object.keys(filesUpdate).map((path) => [routeRoot + path, null]),
    );
  }

  /**
   * Restore composite paths in a deletion result from a single backend.
   */
  private restoreDeleteResult(
    result: DeleteResult,
    filePath: string,
    routePrefix?: string,
  ): DeleteResult {
    const restored = { ...result };
    if (result.path !== undefined) {
      restored.path = filePath;
    }
    if (routePrefix && result.filesUpdate) {
      restored.filesUpdate = this.prefixDeleteFilesUpdate(
        result.filesUpdate,
        routePrefix,
      );
    }
    return restored;
  }

  /**
   * Delete a file or directory, routing to appropriate backend.
   *
   * Parent and root deletions run sequentially across the base backend and any
   * mounted routes below the requested path. A failure stops the fan-out so
   * later backends are left untouched, but earlier deletions cannot be rolled
   * back and are reported as potentially partial.
   *
   * @param filePath - Absolute file path
   * @returns DeleteResult with path or error
   */
  async delete(filePath: string): Promise<DeleteResult> {
    const [baseBackend, baseKey] = this.getBackendAndKey(filePath);
    const baseRoute = this.sortedRoutes.find(([routePrefix]) =>
      this.isPathWithinRoute(filePath, routePrefix),
    )?.[0];
    const targets: Array<{
      backend: BackendProtocolV2;
      key: string;
      routePrefix?: string;
    }> = [{ backend: baseBackend, key: baseKey, routePrefix: baseRoute }];

    for (const [routePrefix, backend] of this.sortedRoutes) {
      if (
        routePrefix !== baseRoute &&
        this.isRouteUnderPath(routePrefix, filePath)
      ) {
        targets.push({ backend, key: "/", routePrefix });
      }
    }

    for (const target of targets) {
      if (!target.backend.delete) {
        const location = target.routePrefix
          ? `mounted route '${target.routePrefix}'`
          : "default backend";
        return {
          error: `Error: deletion is not available for '${filePath}' on ${location}.`,
        };
      }
    }

    if (targets.length === 1) {
      const target = targets[0];
      const result = await target.backend.delete!(target.key);
      return this.restoreDeleteResult(result, filePath, target.routePrefix);
    }

    const filesUpdate: Record<string, null> = {};
    let hasFilesUpdate = false;
    let hasNullFilesUpdate = false;
    let completed = 0;
    let firstNotFound: DeleteResult | undefined;

    for (const target of targets) {
      let result: DeleteResult;
      try {
        result = await target.backend.delete!(target.key);
      } catch (error) {
        const message =
          typeof error === "object" &&
          error !== null &&
          "message" in error &&
          typeof error.message === "string"
            ? error.message
            : String(error);
        return {
          error: `Error deleting '${filePath}': ${message}. Deletion may be partial; ${completed} earlier backend(s) completed and remaining backends were not attempted.`,
        };
      }

      if (result.error) {
        if (/not found/i.test(result.error)) {
          firstNotFound ??= result;
          continue;
        }
        return {
          error: `Error deleting '${filePath}': ${result.error}. Deletion may be partial; ${completed} earlier backend(s) completed and remaining backends were not attempted.`,
        };
      }

      completed += 1;
      if (result.filesUpdate === null) {
        hasNullFilesUpdate = true;
      } else if (result.filesUpdate) {
        hasFilesUpdate = true;
        Object.assign(
          filesUpdate,
          target.routePrefix
            ? this.prefixDeleteFilesUpdate(
                result.filesUpdate,
                target.routePrefix,
              )
            : result.filesUpdate,
        );
      }
    }

    if (completed === 0) {
      return firstNotFound ?? { error: `Error: File '${filePath}' not found` };
    }

    if (hasFilesUpdate) {
      return { path: filePath, filesUpdate };
    }
    if (hasNullFilesUpdate) {
      return { path: filePath, filesUpdate: null };
    }
    return { path: filePath };
  }

  /**
   * Edit a file, routing to appropriate backend.
   *
   * @param filePath - Absolute file path
   * @param oldString - String to find and replace
   * @param newString - Replacement string
   * @param replaceAll - If true, replace all occurrences
   * @returns EditResult with path, occurrences, or error
   */
  async edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll: boolean = false,
  ): Promise<EditResult> {
    const [backend, strippedKey] = this.getBackendAndKey(filePath);
    return await backend.edit(strippedKey, oldString, newString, replaceAll);
  }

  /**
   * Execute a command via the default backend.
   * Execution is not path-specific, so it always delegates to the default backend.
   *
   * @param command - Full shell command string to execute
   * @returns ExecuteResponse with combined output, exit code, and truncation flag
   * @throws Error if the default backend doesn't support command execution
   */
  execute(command: string): Promise<ExecuteResponse> {
    if (!isSandboxBackend(this.default)) {
      throw new Error(
        "Default backend doesn't support command execution (SandboxBackendProtocol). " +
          "To enable execution, provide a default backend that implements SandboxBackendProtocol.",
      );
    }
    return Promise.resolve(this.default.execute(command));
  }

  /**
   * Upload multiple files, batching by backend for efficiency.
   *
   * @param files - List of [path, content] tuples to upload
   * @returns List of FileUploadResponse objects, one per input file
   */
  async uploadFiles(
    files: Array<[string, Uint8Array]>,
  ): Promise<FileUploadResponse[]> {
    const results: Array<FileUploadResponse | null> = Array.from(
      { length: files.length },
      () => null,
    );
    const batchesByBackend = new Map<
      BackendProtocolV2,
      Array<{ idx: number; path: string; content: Uint8Array }>
    >();

    for (let idx = 0; idx < files.length; idx++) {
      const [path, content] = files[idx];
      const [backend, strippedPath] = this.getBackendAndKey(path);

      if (!batchesByBackend.has(backend)) {
        batchesByBackend.set(backend, []);
      }
      batchesByBackend.get(backend)!.push({ idx, path: strippedPath, content });
    }

    for (const [backend, batch] of batchesByBackend) {
      if (!backend.uploadFiles) {
        throw new Error("Backend does not support uploadFiles");
      }

      const batchFiles = batch.map(
        (b) => [b.path, b.content] as [string, Uint8Array],
      );
      const batchResponses = await backend.uploadFiles(batchFiles);

      for (let i = 0; i < batch.length; i++) {
        const originalIdx = batch[i].idx;
        results[originalIdx] = {
          path: files[originalIdx][0], // Original path
          error: batchResponses[i]?.error ?? null,
        };
      }
    }

    return results as FileUploadResponse[];
  }

  /**
   * Download multiple files, batching by backend for efficiency.
   *
   * @param paths - List of file paths to download
   * @returns List of FileDownloadResponse objects, one per input path
   */
  async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    const results: Array<FileDownloadResponse | null> = Array.from(
      { length: paths.length },
      () => null,
    );
    const batchesByBackend = new Map<
      BackendProtocolV2,
      Array<{ idx: number; path: string }>
    >();

    for (let idx = 0; idx < paths.length; idx++) {
      const path = paths[idx];
      const [backend, strippedPath] = this.getBackendAndKey(path);

      if (!batchesByBackend.has(backend)) {
        batchesByBackend.set(backend, []);
      }
      batchesByBackend.get(backend)!.push({ idx, path: strippedPath });
    }

    for (const [backend, batch] of batchesByBackend) {
      if (!backend.downloadFiles) {
        throw new Error("Backend does not support downloadFiles");
      }

      const batchPaths = batch.map((b) => b.path);
      const batchResponses = await backend.downloadFiles(batchPaths);

      for (let i = 0; i < batch.length; i++) {
        const originalIdx = batch[i].idx;
        results[originalIdx] = {
          path: paths[originalIdx], // Original path
          content: batchResponses[i]?.content ?? null,
          error: batchResponses[i]?.error ?? null,
        };
      }
    }

    return results as FileDownloadResponse[];
  }
}
