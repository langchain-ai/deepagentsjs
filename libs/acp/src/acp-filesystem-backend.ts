/**
 * ACP Filesystem Backend
 *
 * Proxies file read/write operations through the ACP client connection,
 * enabling access to unsaved editor buffers and IDE-tracked modifications.
 * Falls back to local filesystem for operations ACP doesn't support.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import {
  FilesystemBackend,
  normalizeReadPagination,
  type WriteResult,
  type ReadResult,
} from "deepagents";

/**
 * Backend that proxies read/write through ACP client while using local
 * filesystem for ls, glob, grep operations.
 */
export class ACPFilesystemBackend extends FilesystemBackend {
  private conn: AgentSideConnection;
  private currentSessionId: string | null = null;
  private sessionStorage = new AsyncLocalStorage<string>();

  constructor(options: { conn: AgentSideConnection; rootDir: string }) {
    // virtualMode confines all path resolution to rootDir: tool paths are
    // treated as virtual paths under the workspace and traversal (.., ~) is
    // blocked, so searches can never escape to the host filesystem. This
    // matches the Python deepagents-acp server, which constructs its backend
    // as FilesystemBackend(root_dir=cwd, virtual_mode=True).
    super({ rootDir: options.rootDir, virtualMode: true });
    this.conn = options.conn;
  }

  setSessionId(sessionId: string): void {
    this.currentSessionId = sessionId;
  }

  /**
   * Run an async or sync callback with an isolated ACP sessionId bound via
   * AsyncLocalStorage, preventing concurrent sessions from overwriting each
   * other's sessionId.
   */
  runWithSession<T>(sessionId: string, fn: () => T): T {
    return this.sessionStorage.run(sessionId, fn);
  }

  private getSessionId(): string | null {
    return this.sessionStorage.getStore() ?? this.currentSessionId;
  }

  // Map an incoming (virtual) tool path to the real absolute path the ACP
  // client expects, reusing the backend's virtual-aware resolution.
  private resolveAbsPath(filePath: string): string {
    return this.resolvePath(filePath);
  }

  /**
   * Read file via ACP client (gets unsaved editor buffers).
   * Falls back to local filesystem if ACP read fails.
   */
  async read(
    filePath: string,
    offset?: number,
    limit?: number,
  ): Promise<ReadResult> {
    const sessionId = this.getSessionId();
    if (!sessionId) {
      return super.read(filePath, offset, limit);
    }

    const absPath = this.resolveAbsPath(filePath);
    try {
      const result = await this.conn.readTextFile({
        sessionId,
        path: absPath,
      } as any);

      let text = (result as any).content ?? (result as any).text ?? "";

      if (offset != null || limit != null) {
        const lines = text.split("\n");
        const totalLines =
          lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
        const normalized = normalizeReadPagination(
          offset ?? 0,
          limit ?? lines.length,
        );
        const start = normalized.offset;
        const readLimit = normalized.limit;
        const sliceEnd = Math.min(start + readLimit, lines.length);
        const end = Math.min(sliceEnd, totalLines);
        const selected = lines.slice(start, sliceEnd);
        text = selected.join("\n");
        if (
          selected.length > 0 &&
          start >= 0 &&
          start < totalLines &&
          readLimit > 0
        ) {
          return {
            content: text,
            totalLines,
            startLine: start + 1,
            endLine: end,
            nextOffset: end < totalLines ? end : undefined,
          };
        }
      }

      return { content: text };
    } catch {
      return super.read(filePath, offset, limit);
    }
  }

  /**
   * Write file via ACP client (IDE tracks modifications).
   * Falls back to local filesystem if ACP write fails.
   */
  async write(filePath: string, content: string): Promise<WriteResult> {
    const sessionId = this.getSessionId();
    if (!sessionId) {
      return super.write(filePath, content);
    }

    const absPath = this.resolveAbsPath(filePath);
    try {
      await this.conn.writeTextFile({
        sessionId,
        path: absPath,
        content,
      } as any);
      return { path: absPath, filesUpdate: null };
    } catch {
      return super.write(filePath, content);
    }
  }
}
