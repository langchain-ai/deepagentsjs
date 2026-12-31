/**
 * Unit tests for the ACP Filesystem Backend
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACPFilesystemBackend } from "./acp-filesystem-backend.js";

describe("ACPFilesystemBackend", () => {
  let mockConn: any;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-backend-test-"));
    fs.writeFileSync(path.join(tmpDir, "local.txt"), "local file content");

    mockConn = {
      readTextFile: vi.fn().mockResolvedValue({ text: "acp file content" }),
      writeTextFile: vi.fn().mockResolvedValue({}),
    };
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("constructor", () => {
    it("should create backend with connection and root dir", () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      expect(backend).toBeInstanceOf(ACPFilesystemBackend);
    });
  });

  describe("read", () => {
    it("should proxy reads through ACP when session is set", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const result = await backend.read("/local.txt");

      expect(mockConn.readTextFile).toHaveBeenCalledTimes(1);
      expect(result.content).toBe("acp file content");
    });

    it("should resolve virtual paths under the workspace root", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      await backend.read("/local.txt");

      const callArgs = mockConn.readTextFile.mock.calls[0][0];
      expect(callArgs.path).toBe(path.join(tmpDir, "local.txt"));
    });

    it("should reject paths that escape the workspace root", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      await expect(backend.read("/../outside.txt")).rejects.toThrow();
      expect(mockConn.readTextFile).not.toHaveBeenCalled();
    });

    it("should fall back to local FS when no session is set", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });

      const result = await backend.read("/local.txt");

      expect(mockConn.readTextFile).not.toHaveBeenCalled();
      expect(result.content).toContain("local file content");
    });

    it("should fall back to local FS when ACP read fails", async () => {
      mockConn.readTextFile.mockRejectedValue(new Error("File not found"));
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const result = await backend.read("/local.txt");

      expect(mockConn.readTextFile).toHaveBeenCalledTimes(1);
      expect(result.content).toContain("local file content");
    });

    it("should handle offset and limit when reading via ACP", async () => {
      mockConn.readTextFile.mockResolvedValue({
        text: "line0\nline1\nline2\nline3\nline4",
      });
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const result = await backend.read("/local.txt", 1, 2);

      expect(result.content).toBe("line1\nline2");
      expect(result).toMatchObject({
        totalLines: 5,
        startLine: 2,
        endLine: 3,
        nextOffset: 3,
      });
    });

    it("should pass sessionId in readTextFile call", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_abc");

      await backend.read("/local.txt");

      expect(mockConn.readTextFile.mock.calls[0][0].sessionId).toBe("sess_abc");
    });
  });

  describe("write", () => {
    it("should proxy writes through ACP when session is set", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const result = await backend.write("/output.txt", "new content");

      expect(mockConn.writeTextFile).toHaveBeenCalledTimes(1);
      expect(result.filesUpdate).toBeNull();
    });

    it("should resolve the virtual path to a real path for writeTextFile", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      await backend.write("/output.txt", "data");

      const callArgs = mockConn.writeTextFile.mock.calls[0][0];
      expect(callArgs.path).toBe(path.join(tmpDir, "output.txt"));
      expect(callArgs.content).toBe("data");
    });

    it("should fall back to local FS when no session is set", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });

      await backend.write("/fallback-write.txt", "written locally");

      expect(mockConn.writeTextFile).not.toHaveBeenCalled();
      expect(
        fs.readFileSync(path.join(tmpDir, "fallback-write.txt"), "utf-8"),
      ).toBe("written locally");
    });

    it("should fall back to local FS when ACP write fails", async () => {
      mockConn.writeTextFile.mockRejectedValue(new Error("Permission denied"));
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const result = await backend.write(
        "/fallback-err.txt",
        "fallback content",
      );

      expect(mockConn.writeTextFile).toHaveBeenCalledTimes(1);
      expect(result).toBeDefined();
      expect(
        fs.readFileSync(path.join(tmpDir, "fallback-err.txt"), "utf-8"),
      ).toBe("fallback content");
    });
  });

  describe("session management", () => {
    it("should switch session IDs between calls", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });

      backend.setSessionId("sess_1");
      await backend.read("/local.txt");
      expect(mockConn.readTextFile.mock.calls[0][0].sessionId).toBe("sess_1");

      backend.setSessionId("sess_2");
      await backend.read("/local.txt");
      expect(mockConn.readTextFile.mock.calls[1][0].sessionId).toBe("sess_2");
    });

    it("should isolate concurrent sessions with runWithSession", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });

      let releaseA!: () => void;
      const gateA = new Promise<void>((resolve) => {
        releaseA = resolve;
      });

      await Promise.all([
        backend.runWithSession("sess_A", async () => {
          await gateA;
          await backend.read("/local.txt");
          await backend.write("/a.txt", "from A");
        }),
        backend.runWithSession("sess_B", async () => {
          await backend.read("/local.txt");
          await backend.write("/b.txt", "from B");
          releaseA();
        }),
      ]);

      expect(mockConn.readTextFile.mock.calls[0][0].sessionId).toBe("sess_B");
      expect(mockConn.readTextFile.mock.calls[1][0].sessionId).toBe("sess_A");
      expect(mockConn.writeTextFile.mock.calls[0][0].sessionId).toBe("sess_B");
      expect(mockConn.writeTextFile.mock.calls[1][0].sessionId).toBe("sess_A");
    });

    it("should prefer runWithSession over setSessionId and restore afterwards", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_default");

      await backend.runWithSession("sess_scoped", async () => {
        await backend.read("/local.txt");
      });
      await backend.read("/local.txt");

      expect(mockConn.readTextFile.mock.calls[0][0].sessionId).toBe(
        "sess_scoped",
      );
      expect(mockConn.readTextFile.mock.calls[1][0].sessionId).toBe(
        "sess_default",
      );
    });
  });

  describe("inherited operations", () => {
    it("should use local FS for ls (no ACP equivalent)", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const lsResult = await backend.ls("/");

      expect(mockConn.readTextFile).not.toHaveBeenCalled();
      expect(mockConn.writeTextFile).not.toHaveBeenCalled();
      expect(lsResult.error).toBeUndefined();
      const entries = lsResult.files || [];
      expect(entries.some((e: any) => e.path.includes("local.txt"))).toBe(true);
    });

    it("should use local FS for grep (no ACP equivalent)", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      await backend.grep("local", "/");

      expect(mockConn.readTextFile).not.toHaveBeenCalled();
    });

    it("should use local FS for glob (no ACP equivalent)", async () => {
      const backend = new ACPFilesystemBackend({
        conn: mockConn,
        rootDir: tmpDir,
      });
      backend.setSessionId("sess_123");

      const globResult = await backend.glob("*.txt", "/");

      expect(mockConn.readTextFile).not.toHaveBeenCalled();
      expect(globResult.error).toBeUndefined();
      const matches = globResult.files || [];
      expect(matches.length).toBeGreaterThan(0);
    });
  });
});
