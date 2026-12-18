/* oxlint-disable no-instanceof/no-instanceof */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { VfsBackend } from "./backend.js";
import { VfsSandboxError } from "./types.js";

describe("VfsBackend", () => {
  let sandbox: VfsBackend;

  afterEach(async () => {
    if (sandbox?.isRunning) {
      await sandbox.stop();
    }
  });

  describe("constructor", () => {
    it("should create a sandbox with default options", () => {
      sandbox = new VfsBackend();
      expect(sandbox.isRunning).toBe(false);
    });

    it("should create a sandbox with custom options", () => {
      sandbox = new VfsBackend({
        mountPath: "/custom",
      });
      expect(sandbox.isRunning).toBe(false);
    });
  });

  describe("initialize", () => {
    it("should initialize the sandbox", async () => {
      sandbox = new VfsBackend();
      await sandbox.initialize();
      expect(sandbox.isRunning).toBe(true);
      expect(sandbox.workingDirectory).toBeTruthy();
    });

    it("should throw if already initialized", async () => {
      sandbox = new VfsBackend();
      await sandbox.initialize();

      await expect(sandbox.initialize()).rejects.toThrow(VfsSandboxError);
      await expect(sandbox.initialize()).rejects.toMatchObject({
        code: "ALREADY_INITIALIZED",
      });
    });

    it("should populate initial files", async () => {
      const encoder = new TextEncoder();
      sandbox = new VfsBackend({
        initialFiles: {
          "/test.txt": "Hello, World!",
          "/src/index.js": "console.log('Hi')",
        },
      });
      await sandbox.initialize();

      const results = await sandbox.downloadFiles([
        "/test.txt",
        "/src/index.js",
      ]);

      expect(results[0].error).toBeNull();
      expect(results[0].content).toEqual(encoder.encode("Hello, World!"));

      expect(results[1].error).toBeNull();
      expect(results[1].content).toEqual(encoder.encode("console.log('Hi')"));
    });
  });

  describe("static create", () => {
    it("should create and initialize in one step", async () => {
      sandbox = await VfsBackend.create();
      expect(sandbox.isRunning).toBe(true);
    });

    it("should create with initial files", async () => {
      sandbox = await VfsBackend.create({
        initialFiles: {
          "/hello.txt": "Hello!",
        },
      });

      const results = await sandbox.downloadFiles(["/hello.txt"]);
      expect(results[0].error).toBeNull();
      expect(new TextDecoder().decode(results[0].content!)).toBe("Hello!");
    });
  });

  describe("grep", () => {
    it("should match any casing with ignoreCase", async () => {
      sandbox = await VfsBackend.create({
        initialFiles: { "/a.txt": "Gmail\nGMAIL\nother" },
      });

      const exact = await sandbox.grep("gmail", "/");
      const ignored = await sandbox.grep("gmail", "/", null, null, {
        ignoreCase: true,
      });

      expect(exact.matches).toHaveLength(0);
      expect(ignored.matches!.map((m) => m.line)).toEqual([1, 2]);
    });
  });

  describe("uploadFiles", () => {
    beforeEach(async () => {
      sandbox = await VfsBackend.create();
    });

    it("should throw if not initialized", async () => {
      const uninitSandbox = new VfsBackend();
      await expect(
        uninitSandbox.uploadFiles([["test.txt", new Uint8Array([])]]),
      ).rejects.toThrow(VfsSandboxError);
    });

    it("should upload a single file", async () => {
      const encoder = new TextEncoder();
      const content = encoder.encode("Hello, File!");

      const results = await sandbox.uploadFiles([["test.txt", content]]);

      expect(results).toHaveLength(1);
      expect(results[0].path).toBe("test.txt");
      expect(results[0].error).toBeNull();

      // Verify file was written
      const downloaded = await sandbox.downloadFiles(["test.txt"]);
      expect(downloaded[0].content).toEqual(content);
    });

    it("should upload multiple files", async () => {
      const encoder = new TextEncoder();
      const files: Array<[string, Uint8Array]> = [
        ["file1.txt", encoder.encode("Content 1")],
        ["file2.txt", encoder.encode("Content 2")],
        ["nested/file3.txt", encoder.encode("Content 3")],
      ];

      const results = await sandbox.uploadFiles(files);

      expect(results).toHaveLength(3);
      expect(results.every((r) => r.error === null)).toBe(true);
    });

    it("should create parent directories", async () => {
      const encoder = new TextEncoder();
      const results = await sandbox.uploadFiles([
        ["deep/nested/path/file.txt", encoder.encode("Deep content")],
      ]);

      expect(results[0].error).toBeNull();

      const downloaded = await sandbox.downloadFiles([
        "deep/nested/path/file.txt",
      ]);
      expect(downloaded[0].error).toBeNull();
    });
  });

  describe("delete", () => {
    beforeEach(async () => {
      sandbox = await VfsBackend.create({
        initialFiles: {
          "/keep.txt": "keep",
          "/drop.txt": "drop",
          "/dir/nested.txt": "nested",
        },
      });
    });

    it("should delete an existing file", async () => {
      const result = await sandbox.delete("/drop.txt");

      expect(result.error).toBeUndefined();
      expect(result.path).toBe("/drop.txt");
      const downloaded = await sandbox.downloadFiles(["/drop.txt"]);
      expect(downloaded[0].error).toBe("file_not_found");
    });

    it("should return an error for missing files", async () => {
      const result = await sandbox.delete("/missing.txt");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("not found");
    });

    it("should delete directories recursively", async () => {
      const result = await sandbox.delete("/dir");

      expect(result.error).toBeUndefined();
      expect(result.path).toBe("/dir");
      const nested = await sandbox.downloadFiles(["/dir/nested.txt"]);
      expect(nested[0].error).toBe("file_not_found");
      const kept = await sandbox.downloadFiles(["/keep.txt"]);
      expect(kept[0].error).toBeNull();
    });

    it("should only delete the target file", async () => {
      await sandbox.delete("/drop.txt");

      const downloaded = await sandbox.downloadFiles(["/keep.txt"]);
      expect(downloaded[0].error).toBeNull();
    });

    it("should unlink a directory symlink without deleting its target", async () => {
      sandbox.instance.symlinkSync(
        `${sandbox.workingDirectory}/dir`,
        `${sandbox.workingDirectory}/dir-link`,
      );

      const result = await sandbox.delete("/dir-link");

      expect(result).toEqual({ path: "/dir-link" });
      expect(
        sandbox.instance.existsSync(`${sandbox.workingDirectory}/dir-link`),
      ).toBe(false);
      const target = await sandbox.downloadFiles(["/dir/nested.txt"]);
      expect(target[0].error).toBeNull();
    });

    it("should unlink a dangling symlink", async () => {
      const linkPath = `${sandbox.workingDirectory}/dangling-link`;
      sandbox.instance.symlinkSync(
        `${sandbox.workingDirectory}/missing-target`,
        linkPath,
      );

      const result = await sandbox.delete("/dangling-link");

      expect(result).toEqual({ path: "/dangling-link" });
      expect(() => sandbox.instance.lstatSync(linkPath)).toThrow();
    });
  });

  describe("downloadFiles", () => {
    beforeEach(async () => {
      sandbox = await VfsBackend.create({
        initialFiles: {
          "/existing.txt": "Existing content",
          "/dir/nested.txt": "Nested content",
        },
      });
    });

    it("should throw if not initialized", async () => {
      const uninitSandbox = new VfsBackend();
      await expect(uninitSandbox.downloadFiles(["test.txt"])).rejects.toThrow(
        VfsSandboxError,
      );
    });

    it("should download an existing file", async () => {
      const results = await sandbox.downloadFiles(["/existing.txt"]);

      expect(results).toHaveLength(1);
      expect(results[0].path).toBe("/existing.txt");
      expect(results[0].error).toBeNull();
      expect(new TextDecoder().decode(results[0].content!)).toBe(
        "Existing content",
      );
    });

    it("should return error for non-existent file", async () => {
      const results = await sandbox.downloadFiles(["/nonexistent.txt"]);

      expect(results).toHaveLength(1);
      expect(results[0].path).toBe("/nonexistent.txt");
      expect(results[0].content).toBeNull();
      expect(results[0].error).toBe("file_not_found");
    });

    it("should download multiple files", async () => {
      const results = await sandbox.downloadFiles([
        "/existing.txt",
        "/dir/nested.txt",
      ]);

      expect(results).toHaveLength(2);
      expect(results[0].error).toBeNull();
      expect(results[1].error).toBeNull();
    });

    it("should handle mixed success and failure", async () => {
      const results = await sandbox.downloadFiles([
        "/existing.txt",
        "/missing.txt",
      ]);

      expect(results).toHaveLength(2);
      expect(results[0].error).toBeNull();
      expect(results[1].error).toBe("file_not_found");
    });
  });

  describe("write", () => {
    beforeEach(async () => {
      sandbox = await VfsBackend.create({
        initialFiles: {
          "/existing.txt": "old content",
        },
      });
    });

    it("should overwrite existing text files", async () => {
      const result = await sandbox.write("/existing.txt", "new content");
      expect(result.error).toBeUndefined();

      const downloaded = await sandbox.downloadFiles(["/existing.txt"]);
      expect(downloaded[0].error).toBeNull();
      expect(new TextDecoder().decode(downloaded[0].content!)).toBe(
        "new content",
      );
    });
  });

  it("should reject writes through symlinks", async () => {
    sandbox = await VfsBackend.create();
    sandbox.instance.writeFileSync("/workspace/target.txt", "original");
    sandbox.instance.symlinkSync(
      "/workspace/target.txt",
      "/workspace/link.txt",
    );

    const result = await sandbox.write("/link.txt", "replacement");

    expect(result.error).toContain("is a symlink");
    const target = await sandbox.downloadFiles(["/target.txt"]);
    expect(new TextDecoder().decode(target[0].content!)).toBe("original");
  });

  describe("readRaw", () => {
    beforeEach(async () => {
      sandbox = await VfsBackend.create({
        initialFiles: {
          "/test.txt": "hello world",
        },
      });
    });

    it("should return ReadRawResult with v2 shape", async () => {
      const raw = await sandbox.readRaw("/test.txt");
      expect(raw.error).toBeUndefined();
      expect(raw.data).toBeDefined();
      expect(typeof raw.data!.content).toBe("string");
      expect(raw.data!.content).toBe("hello world");
      expect((raw.data as any).mimeType).toBe("text/plain");
      expect(raw.data!.created_at).toBeDefined();
      expect(raw.data!.modified_at).toBeDefined();
    });

    it("should return error for missing file", async () => {
      const raw = await sandbox.readRaw("/nonexistent.txt");
      expect(raw.error).toBeDefined();
      expect(raw.data).toBeUndefined();
    });
  });

  describe("stop", () => {
    it("should stop the sandbox", async () => {
      sandbox = await VfsBackend.create();
      expect(sandbox.isRunning).toBe(true);

      await sandbox.stop();
      expect(sandbox.isRunning).toBe(false);
    });

    it("should be safe to call multiple times", async () => {
      sandbox = await VfsBackend.create();

      await sandbox.stop();
      await sandbox.stop(); // Should not throw
      expect(sandbox.isRunning).toBe(false);
    });
  });
});

describe("VfsSandboxError", () => {
  it("should create error with message and code", () => {
    const error = new VfsSandboxError("Test error", "NOT_INITIALIZED");

    expect(error.message).toBe("Test error");
    expect(error.code).toBe("NOT_INITIALIZED");
    expect(error.name).toBe("VfsSandboxError");
  });

  it("should create error with cause", () => {
    const cause = new Error("Original error");
    const error = new VfsSandboxError("Wrapped error", "COMMAND_FAILED", cause);

    expect(error.cause).toBe(cause);
  });

  it("should be instanceof Error", () => {
    const error = new VfsSandboxError("Test", "NOT_INITIALIZED");
    expect(error instanceof Error).toBe(true);
    expect(error instanceof VfsSandboxError).toBe(true);
  });
});
