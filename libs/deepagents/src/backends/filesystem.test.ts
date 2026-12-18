import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import * as os from "os";
import { execFileSync } from "child_process";
import { FilesystemBackend, toSlashRootedPath } from "./filesystem.js";
import { getRealpath } from "./realpath.js";

/** The internal realpath hook, asserted present. */
const realpathOf = (backend: object) => getRealpath(backend)!;

/**
 * Helper to write a file with automatic parent directory creation
 */
async function writeFile(filePath: string, content: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf-8");
}

/**
 * Helper to create a unique temporary directory for each test
 */
function createTempDir(): string {
  return fsSync.mkdtempSync(path.join(os.tmpdir(), "deepagents-test-"));
}

/**
 * Helper to recursively remove a directory
 */
async function removeDir(dirPath: string) {
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore errors during cleanup
  }
}

describe("FilesystemBackend", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
  });

  afterEach(async () => {
    await removeDir(tmpDir);
  });

  it("should work in normal mode with absolute paths", async () => {
    const root = tmpDir;
    const f1 = path.join(root, "a.txt");
    const f2 = path.join(root, "dir", "b.py");
    await writeFile(f1, "hello fs");
    await writeFile(f2, "print('x')\nhello");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const lsResult = await backend.ls(root);
    expect(lsResult.error).toBeUndefined();
    const paths = new Set(lsResult.files!.map((i) => i.path));
    expect(paths.has(f1)).toBe(true);
    expect(paths.has(f2)).toBe(false);
    expect(paths.has(path.join(root, "dir") + path.sep)).toBe(true);

    const txt = await backend.read(f1);
    expect(txt.content).toContain("hello fs");

    const editMsg = await backend.edit(f1, "fs", "filesystem", false);
    expect(editMsg).toBeDefined();
    expect(editMsg.error).toBeUndefined();
    expect(editMsg.occurrences).toBe(1);

    const writeMsg = await backend.write(
      path.join(root, "new.txt"),
      "new content",
    );
    expect(writeMsg).toBeDefined();
    expect(writeMsg.error).toBeUndefined();
    expect(writeMsg.path).toContain("new.txt");

    const matches = await backend.grep("hello", root);
    expect(matches.matches).toBeDefined();
    expect(matches.matches!.some((m) => m.path.endsWith("a.txt"))).toBe(true);

    const globResults = await backend.glob("**/*.py", root);
    expect(globResults.error).toBeUndefined();
    expect(globResults.files!.some((i) => i.path === f2)).toBe(true);
  });

  it("should overwrite existing files in normal mode", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "existing.txt");
    await writeFile(filePath, "old content");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const result = await backend.write(filePath, "new content");
    expect(result.error).toBeUndefined();
    expect(await fs.readFile(filePath, "utf-8")).toBe("new content");
  });

  it("should work in virtual mode with sandboxed paths", async () => {
    const root = tmpDir;
    const f1 = path.join(root, "a.txt");
    const f2 = path.join(root, "dir", "b.md");
    await writeFile(f1, "hello virtual");
    await writeFile(f2, "content");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: true,
    });

    const lsResult = await backend.ls("/");
    expect(lsResult.error).toBeUndefined();
    const paths = new Set(lsResult.files!.map((i) => i.path));
    expect(paths.has("/a.txt")).toBe(true);
    expect(paths.has("/dir/b.md")).toBe(false);
    expect(paths.has("/dir/")).toBe(true);

    const txt = await backend.read("/a.txt");
    expect(txt.content).toContain("hello virtual");

    const editMsg = await backend.edit("/a.txt", "virtual", "virt", false);
    expect(editMsg).toBeDefined();
    expect(editMsg.error).toBeUndefined();
    expect(editMsg.occurrences).toBe(1);

    const writeMsg = await backend.write("/new.txt", "x");
    expect(writeMsg).toBeDefined();
    expect(writeMsg.error).toBeUndefined();
    expect(fsSync.existsSync(path.join(root, "new.txt"))).toBe(true);

    const matches = await backend.grep("virt", "/");
    expect(matches.matches).toBeDefined();
    expect(matches.matches!.some((m) => m.path === "/a.txt")).toBe(true);

    const globResults = await backend.glob("**/*.md", "/");
    expect(globResults.error).toBeUndefined();
    expect(globResults.files!.some((i) => i.path === "/dir/b.md")).toBe(true);

    // Special characters like "[" are treated literally (not regex), returns empty list or matches
    const literalResult = await backend.grep("[", "/");
    expect(literalResult.matches).toBeDefined();

    const traversalError = await backend.read("/../a.txt");
    expect(traversalError.error).toBeDefined();
    expect(traversalError.error).toContain("Path traversal not allowed");
  });

  it.each([
    ["ripgrep", false],
    ["fallback", true],
  ])("grep ignoreCase matches any casing (%s)", async (_name, fallback) => {
    await writeFile(path.join(tmpDir, "a.txt"), "Gmail\nGMAIL\nother");
    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    if (fallback) {
      vi.spyOn(
        backend as unknown as { ripgrepSearch: () => Promise<null> },
        "ripgrepSearch",
      ).mockResolvedValue(null);
    }

    const exact = await backend.grep("gmail", "/");
    const ignored = await backend.grep("gmail", "/", null, null, {
      ignoreCase: true,
    });

    expect(exact.matches).toHaveLength(0);
    expect(ignored.matches!.map((m) => m.line)).toEqual([1, 2]);
  });

  it("should overwrite existing files in virtual mode", async () => {
    const root = tmpDir;
    await writeFile(path.join(root, "existing.txt"), "old content");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: true,
    });

    const result = await backend.write("/existing.txt", "new content");
    expect(result.error).toBeUndefined();
    expect(await fs.readFile(path.join(root, "existing.txt"), "utf-8")).toBe(
      "new content",
    );
  });

  it("should create the root directory on first write when it doesn't exist yet", async () => {
    const root = path.join(tmpDir, "does-not-exist-yet");
    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: true,
    });

    const result = await backend.write("/new.txt", "hello");

    expect(result.error).toBeUndefined();
    expect(await fs.readFile(path.join(root, "new.txt"), "utf-8")).toBe(
      "hello",
    );
  });

  it("should list nested directories correctly in virtual mode", async () => {
    const root = tmpDir;

    const files: Record<string, string> = {
      [path.join(root, "config.json")]: "config",
      [path.join(root, "src", "main.py")]: "code",
      [path.join(root, "src", "utils", "helper.py")]: "utils code",
      [path.join(root, "src", "utils", "common.py")]: "common utils",
      [path.join(root, "docs", "readme.md")]: "documentation",
      [path.join(root, "docs", "api", "reference.md")]: "api docs",
    };

    for (const [filePath, content] of Object.entries(files)) {
      await writeFile(filePath, content);
    }

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: true,
    });

    const rootListing = await backend.ls("/");
    expect(rootListing.error).toBeUndefined();
    const rootPaths = rootListing.files!.map((fi) => fi.path);
    expect(rootPaths).toContain("/config.json");
    expect(rootPaths).toContain("/src/");
    expect(rootPaths).toContain("/docs/");
    expect(rootPaths).not.toContain("/src/main.py");
    expect(rootPaths).not.toContain("/src/utils/helper.py");

    const srcListing = await backend.ls("/src/");
    expect(srcListing.error).toBeUndefined();
    const srcPaths = srcListing.files!.map((fi) => fi.path);
    expect(srcPaths).toContain("/src/main.py");
    expect(srcPaths).toContain("/src/utils/");
    expect(srcPaths).not.toContain("/src/utils/helper.py");

    const utilsListing = await backend.ls("/src/utils/");
    expect(utilsListing.error).toBeUndefined();
    const utilsPaths = utilsListing.files!.map((fi) => fi.path);
    expect(utilsPaths).toContain("/src/utils/helper.py");
    expect(utilsPaths).toContain("/src/utils/common.py");
    expect(utilsPaths.length).toBe(2);

    const emptyListing = await backend.ls("/nonexistent/");
    expect(emptyListing.error).toBeUndefined();
    expect(emptyListing.files).toEqual([]);
  });

  it("should list nested directories correctly in normal mode", async () => {
    const root = tmpDir;

    const files: Record<string, string> = {
      [path.join(root, "file1.txt")]: "content1",
      [path.join(root, "subdir", "file2.txt")]: "content2",
      [path.join(root, "subdir", "nested", "file3.txt")]: "content3",
    };

    for (const [filePath, content] of Object.entries(files)) {
      await writeFile(filePath, content);
    }

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const rootListing = await backend.ls(root);
    expect(rootListing.error).toBeUndefined();
    const rootPaths = rootListing.files!.map((fi) => fi.path);
    expect(rootPaths).toContain(path.join(root, "file1.txt"));
    expect(rootPaths).toContain(path.join(root, "subdir") + path.sep);
    expect(rootPaths).not.toContain(path.join(root, "subdir", "file2.txt"));

    const subdirListing = await backend.ls(path.join(root, "subdir"));
    expect(subdirListing.error).toBeUndefined();
    const subdirPaths = subdirListing.files!.map((fi) => fi.path);
    expect(subdirPaths).toContain(path.join(root, "subdir", "file2.txt"));
    expect(subdirPaths).toContain(
      path.join(root, "subdir", "nested") + path.sep,
    );
    expect(subdirPaths).not.toContain(
      path.join(root, "subdir", "nested", "file3.txt"),
    );
  });

  it("should handle trailing slashes consistently", async () => {
    const root = tmpDir;

    const files: Record<string, string> = {
      [path.join(root, "file.txt")]: "content",
      [path.join(root, "dir", "nested.txt")]: "nested",
    };

    for (const [filePath, content] of Object.entries(files)) {
      await writeFile(filePath, content);
    }

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: true,
    });

    const listingWithSlash = await backend.ls("/");
    expect(listingWithSlash.error).toBeUndefined();
    expect(listingWithSlash.files!.length).toBeGreaterThan(0);

    const listing = await backend.ls("/");
    expect(listing.error).toBeUndefined();
    const paths = listing.files!.map((fi) => fi.path);
    expect(paths).toEqual([...paths].sort());

    const listing1 = await backend.ls("/dir/");
    expect(listing1.error).toBeUndefined();
    const listing2 = await backend.ls("/dir");
    expect(listing2.error).toBeUndefined();
    expect(listing1.files!.length).toBe(listing2.files!.length);
    expect(listing1.files!.map((fi) => fi.path)).toEqual(
      listing2.files!.map((fi) => fi.path),
    );

    const empty = await backend.ls("/nonexistent/");
    expect(empty.error).toBeUndefined();
    expect(empty.files).toEqual([]);
  });

  it("should handle large file writes correctly", async () => {
    const root = tmpDir;
    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: true,
    });

    const largeContent = "f".repeat(10000);
    const writeResult = await backend.write("/large_file.txt", largeContent);

    expect(writeResult.error).toBeUndefined();
    expect(writeResult.path).toBe("/large_file.txt");

    const readContent = await backend.read("/large_file.txt");
    expect(readContent.content).toContain(largeContent.substring(0, 100));

    const savedFile = path.join(root, "large_file.txt");
    expect(fsSync.existsSync(savedFile)).toBe(true);
  });

  it("should read multiline content", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "multiline.txt");
    await writeFile(filePath, "line1\nline2\nline3");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const txt = await backend.read(filePath);
    expect(txt.content).toContain("line1");
    expect(txt.content).toContain("line2");
    expect(txt.content).toContain("line3");
  });

  it("should return pagination metadata for partial text reads", async () => {
    const filePath = path.join(tmpDir, "paginated.txt");
    await writeFile(filePath, "line1\nline2\nline3\nline4");
    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: false,
    });

    const result = await backend.read(filePath, 1, 2);

    expect(result.content).toBe("line2\nline3");
    expect(result).toMatchObject({
      totalLines: 4,
      startLine: 2,
      endLine: 3,
      nextOffset: 3,
    });
  });

  it("should handle empty files", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "empty.txt");
    await writeFile(filePath, "");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const txt = await backend.read(filePath);
    expect(txt.content).toContain("empty contents");
  });

  it("should return error when editing non-empty file with empty oldString", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "test.txt");
    await writeFile(filePath, "hello world");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const result = await backend.edit(filePath, "", "replacement", false);
    expect(result.error).toBeDefined();
    expect(result.error).toContain("oldString cannot be empty");
    expect(result.occurrences).toBeUndefined();
  });

  it("should set initial content when editing empty file with empty oldString", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "empty.txt");
    await writeFile(filePath, "");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const result = await backend.edit(filePath, "", "initial content", false);
    expect(result.error).toBeUndefined();
    expect(result.occurrences).toBe(0);
    expect(result.path).toBe(filePath);

    // Verify the file now has content
    const content = await backend.read(filePath);
    expect(content.content).toContain("initial content");
  });

  it("should handle files with trailing newlines", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "trailing.txt");
    await writeFile(filePath, "line1\nline2\n");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const txt = await backend.read(filePath);
    expect(txt.content).toContain("line1");
    expect(txt.content).toContain("line2");
    expect(txt.totalLines).toBe(2);
    expect(txt.endLine).toBe(2);
    expect(txt.nextOffset).toBeUndefined();
  });

  it("should handle unicode content", async () => {
    const root = tmpDir;
    const filePath = path.join(root, "unicode.txt");
    await writeFile(filePath, "Hello 世界\n🚀 emoji\nΩ omega");

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const txt = await backend.read(filePath);
    expect(txt.content).toContain("Hello 世界");
    expect(txt.content).toContain("🚀 emoji");
    expect(txt.content).toContain("Ω omega");
  });

  it("should handle non-existent files consistently", async () => {
    const root = tmpDir;
    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const nonexistentPath = path.join(root, "nonexistent.txt");

    const readResult = await backend.read(nonexistentPath);
    expect(readResult.error).toBeDefined();
  });

  it("should delete directories recursively in virtual mode", async () => {
    const root = tmpDir;
    await writeFile(path.join(root, "work", "a.txt"), "a");
    await writeFile(path.join(root, "work", "sub", "b.txt"), "b");
    await writeFile(path.join(root, "keep.txt"), "keep");

    const backend = new FilesystemBackend({ rootDir: root, virtualMode: true });
    const result = await backend.delete("/work");

    expect(result.error).toBeUndefined();
    expect(fsSync.existsSync(path.join(root, "work"))).toBe(false);
    expect(fsSync.existsSync(path.join(root, "keep.txt"))).toBe(true);
  });

  it("should handle symlinks securely", async () => {
    const root = tmpDir;
    const targetFile = path.join(root, "target.txt");
    const symlinkFile = path.join(root, "symlink.txt");

    await writeFile(targetFile, "target content");
    try {
      await fs.symlink(targetFile, symlinkFile);
    } catch {
      // Skip test if symlinks aren't supported (e.g., Windows without admin)
      return;
    }

    const backend = new FilesystemBackend({
      rootDir: root,
      virtualMode: false,
    });

    const readResult = await backend.read(symlinkFile);
    expect(readResult.error).toBeDefined();

    const writeResult = await backend.write(symlinkFile, "replacement");
    expect(writeResult.error).toBeDefined();
    expect(writeResult.error).toContain("symlink");
    expect(await fs.readFile(targetFile, "utf-8")).toBe("target content");

    const deleteResult = await backend.delete(symlinkFile);
    expect(deleteResult.error).toBeUndefined();
    expect(fsSync.existsSync(symlinkFile)).toBe(false);
    expect(await fs.readFile(targetFile, "utf-8")).toBe("target content");
  });

  describe("delete", () => {
    it("should delete an existing file", async () => {
      const root = tmpDir;
      const filePath = path.join(root, "drop.txt");
      await writeFile(filePath, "drop");
      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: false,
      });

      const result = await backend.delete(filePath);

      expect(result.error).toBeUndefined();
      expect(result.path).toBe(filePath);
      await expect(fs.stat(filePath)).rejects.toThrow();
    });

    it("should return an error for missing files", async () => {
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/missing.txt");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("not found");
    });

    it("should delete directories recursively", async () => {
      await fs.mkdir(path.join(tmpDir, "sub"));
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/sub");

      expect(result.path).toBe("/sub");
      expect(result.error).toBeUndefined();
      await expect(fs.stat(path.join(tmpDir, "sub"))).rejects.toThrow();
    });

    it("should clear virtual root contents without deleting the root", async () => {
      await writeFile(path.join(tmpDir, "root.txt"), "root");
      await writeFile(path.join(tmpDir, "nested", "child.txt"), "child");
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/");

      expect(result.path).toBe("/");
      expect(result.error).toBeUndefined();
      await expect(fs.stat(tmpDir)).resolves.toMatchObject({});
      await expect(fs.readdir(tmpDir)).resolves.toEqual([]);
    });

    it("should only remove the target file", async () => {
      await writeFile(path.join(tmpDir, "keep.txt"), "keep");
      await writeFile(path.join(tmpDir, "drop.txt"), "drop");
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/drop.txt");

      expect(result.error).toBeUndefined();
      await expect(fs.stat(path.join(tmpDir, "drop.txt"))).rejects.toThrow();
      await expect(
        fs.stat(path.join(tmpDir, "keep.txt")),
      ).resolves.toBeDefined();
    });

    it("should reject virtual-mode path traversal", async () => {
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/../outside.txt");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("Path traversal not allowed");
    });

    it("should reject a symlinked parent directory that escapes the virtual root", async () => {
      const outsideDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "deepagents-outside-"),
      );
      const outsideFile = path.join(outsideDir, "secret.txt");
      await writeFile(outsideFile, "secret");
      try {
        await fs.symlink(outsideDir, path.join(tmpDir, "link"), "dir");
      } catch {
        await removeDir(outsideDir);
        return;
      }
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/link/secret.txt");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("resolves outside root directory");
      await expect(fs.stat(outsideFile)).resolves.toBeDefined();
      await removeDir(outsideDir);
    });

    it("should delete an empty directory", async () => {
      await fs.mkdir(path.join(tmpDir, "empty"));
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/empty");

      expect(result.error).toBeUndefined();
      expect(result.path).toBe("/empty");
      await expect(fs.stat(path.join(tmpDir, "empty"))).rejects.toThrow();
    });

    it("should delete a directory recursively while leaving siblings", async () => {
      await writeFile(path.join(tmpDir, "sub", "b.txt"), "b");
      await writeFile(path.join(tmpDir, "sub", "deep", "d.txt"), "d");
      await writeFile(path.join(tmpDir, "keep.txt"), "keep");
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/sub");

      expect(result.error).toBeUndefined();
      expect(result.path).toBe("/sub");
      await expect(fs.stat(path.join(tmpDir, "sub"))).rejects.toThrow();
      await expect(
        fs.stat(path.join(tmpDir, "keep.txt")),
      ).resolves.toBeDefined();
    });

    it("should unlink a directory symlink without following it (non-virtual)", async () => {
      const targetDir = path.join(tmpDir, "target");
      await writeFile(path.join(targetDir, "keep.txt"), "keep");
      const linkPath = path.join(tmpDir, "link");
      try {
        await fs.symlink(targetDir, linkPath, "dir");
      } catch {
        return; // symlinks unsupported on this platform
      }
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: false,
      });

      const result = await backend.delete(linkPath);

      expect(result.error).toBeUndefined();
      expect(result.path).toBe(linkPath);
      // The link is gone but its target's contents survive.
      await expect(fs.lstat(linkPath)).rejects.toThrow();
      await expect(
        fs.stat(path.join(targetDir, "keep.txt")),
      ).resolves.toBeDefined();
    });

    it("should return an error instead of throwing when removal fails", async () => {
      // A regular file used as a parent directory makes the OS reject the
      // removal (ENOTDIR), exercising the catch-all error path without mocking
      // the fs module (whose ESM exports are not spy-able here).
      const filePath = path.join(tmpDir, "a.txt");
      await writeFile(filePath, "a");
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: false,
      });

      const result = await backend.delete(path.join(filePath, "child.txt"));

      expect(result.path).toBeUndefined();
      expect(result.error).toBeDefined();
      // The file itself must survive a failed delete of a bogus child path.
      await expect(fs.stat(filePath)).resolves.toBeDefined();
    });

    it("should not delete an unrelated ancestor when a parent directory is missing", async () => {
      await writeFile(path.join(tmpDir, "important.txt"), "keep me");
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.delete("/missing/important.txt");

      expect(result.error).toBeDefined();
      await expect(
        fs.stat(path.join(tmpDir, "important.txt")),
      ).resolves.toBeDefined();
    });
  });

  describe("binary file handling", () => {
    it("should read binary files as Uint8Array", async () => {
      const root = tmpDir;
      // PNG header bytes
      const pngHeader = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const filePath = path.join(root, "image.png");
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, pngHeader);

      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: false,
      });

      const result = await backend.read(filePath);
      expect(result.error).toBeUndefined();
      expect(result.content).toBeInstanceOf(Uint8Array);
      expect(result.content).toEqual(new Uint8Array(pngHeader));
    });

    it("should write binary files by decoding base64", async () => {
      const root = tmpDir;
      const pngHeader = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const base64Content = pngHeader.toString("base64");

      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: true,
      });

      const writeResult = await backend.write("/image.png", base64Content);
      expect(writeResult.error).toBeUndefined();

      // Verify raw bytes on disk match the original
      const rawBytes = await fs.readFile(path.join(root, "image.png"));
      expect(Buffer.compare(rawBytes, pngHeader)).toBe(0);
    });

    it("should roundtrip binary files through write and read", async () => {
      const root = tmpDir;
      const pngHeader = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const base64Content = Buffer.from(pngHeader).toString("base64");

      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: true,
      });

      await backend.write("/image.png", base64Content);
      const result = await backend.read("/image.png");
      expect(result.content).toBeInstanceOf(Uint8Array);
      expect(result.content).toEqual(pngHeader);
    });

    it("should not paginate binary files", async () => {
      const root = tmpDir;
      // Create binary content larger than a few lines
      const binaryData = Buffer.alloc(2000, 0xab);
      const filePath = path.join(root, "data.pdf");
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, binaryData);

      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: false,
      });

      // Read with a small limit — should still return full Uint8Array content
      const result = await backend.read(filePath, 0, 1);
      expect(result.error).toBeUndefined();
      expect(result.content).toBeInstanceOf(Uint8Array);
      expect(result.content).toEqual(new Uint8Array(binaryData));
    });
  });

  describe("readRaw", () => {
    it("should return v2 format for text files", async () => {
      const root = tmpDir;
      const filePath = path.join(root, "test.txt");
      await writeFile(filePath, "line1\nline2");

      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: false,
      });

      const result = await backend.readRaw(filePath);
      expect(result.error).toBeUndefined();
      expect(typeof result.data!.content).toBe("string");
      expect(result.data!.content).toBe("line1\nline2");
      expect(result.data!.created_at).toBeDefined();
      expect(result.data!.modified_at).toBeDefined();
    });

    it("should return Uint8Array v2 format for binary files", async () => {
      const root = tmpDir;
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const filePath = path.join(root, "image.png");
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, pngHeader);

      const backend = new FilesystemBackend({
        rootDir: root,
        virtualMode: false,
      });

      const result = await backend.readRaw(filePath);
      expect(result.error).toBeUndefined();
      expect(result.data!.content).toBeInstanceOf(Uint8Array);
      expect(result.data!.content).toEqual(new Uint8Array(pngHeader));
    });
  });

  describe("downloadFiles", () => {
    it("should return the bytes of a regular file", async () => {
      const filePath = path.join(tmpDir, "data.bin");
      await fs.writeFile(filePath, Buffer.from([0x00, 0x01, 0xff]));

      const backend = new FilesystemBackend({ rootDir: tmpDir });

      const [result] = await backend.downloadFiles([filePath]);
      expect(result.error).toBeNull();
      expect(Buffer.from(result.content!)).toEqual(
        Buffer.from([0x00, 0x01, 0xff]),
      );
    });

    it("should report is_directory for a directory", async () => {
      const dirPath = path.join(tmpDir, "subdir");
      await fs.mkdir(dirPath);

      const backend = new FilesystemBackend({ rootDir: tmpDir });

      const [result] = await backend.downloadFiles([dirPath]);
      expect(result).toEqual({
        path: dirPath,
        content: null,
        error: "is_directory",
      });
    });

    it.skipIf(process.platform === "win32")(
      "should report file_not_found for a FIFO without blocking",
      async () => {
        const fifoPath = path.join(tmpDir, "pipe");
        execFileSync("mkfifo", [fifoPath]);

        const backend = new FilesystemBackend({ rootDir: tmpDir });

        const [result] = await backend.downloadFiles([fifoPath]);
        expect(result).toEqual({
          path: fifoPath,
          content: null,
          error: "file_not_found",
        });
      },
      2000,
    );
  });
});

/**
 * Returns true when the platform lets an unprivileged process create symlinks
 */
function symlinksSupported(): boolean {
  const probe = fsSync.mkdtempSync(
    path.join(os.tmpdir(), "deepagents-symlink-probe-"),
  );
  try {
    fsSync.symlinkSync("target", path.join(probe, "link"));
    return true;
  } catch {
    return false;
  } finally {
    fsSync.rmSync(probe, { recursive: true, force: true });
  }
}
const CAN_SYMLINK = symlinksSupported();

describe("FilesystemBackend symlink cycle handling", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
  });

  afterEach(async () => {
    await removeDir(tmpDir);
  });

  /**
   * Build a tree with real files, an `ln -s . sub/sub` cycle (must not be
   * descended into), and a symlink-to-file `alias.txt -> real.txt` (must still
   * be reported).
   */
  async function buildCycle(root: string) {
    await writeFile(path.join(root, "real.txt"), "needle-content");
    await writeFile(path.join(root, "sub", "inner.txt"), "needle-content");
    await fs.symlink(".", path.join(root, "sub", "sub"));
    await fs.symlink(path.join(root, "real.txt"), path.join(root, "alias.txt"));
  }

  // A file reached by following the cycle looks like `.../sub/sub/inner.txt`;
  // the real file is only ever `.../sub/inner.txt`.
  const followedCycle = (p: string) => /sub[\\/]sub/.test(p);

  it.skipIf(!CAN_SYMLINK)(
    "glob does not descend into a directory symlink cycle",
    async () => {
      await buildCycle(tmpDir);
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: false,
      });

      const result = await backend.glob("**/*", tmpDir);

      expect(result.error).toBeUndefined();
      const paths = result.files!.map((f) => f.path);
      expect(paths.some((p) => p.endsWith("inner.txt"))).toBe(true);
      expect(paths.some((p) => p.endsWith("real.txt"))).toBe(true);
      // A symlink pointing at a regular file must still be reported (not
      // silently dropped by `onlyFiles` + `followSymbolicLinks: false`).
      expect(paths.some((p) => p.endsWith("alias.txt"))).toBe(true);
      expect(paths.some(followedCycle)).toBe(false);
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "grep does not descend into a directory symlink cycle",
    async () => {
      await buildCycle(tmpDir);
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: false,
      });

      const result = await backend.grep("needle-content", tmpDir);

      expect(result.error).toBeUndefined();
      const paths = (result.matches ?? []).map((m) => m.path);
      expect(paths.some((p) => p.endsWith("inner.txt"))).toBe(true);
      expect(paths.some(followedCycle)).toBe(false);
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "grep fallback does not follow a symlink out of the search root",
    async () => {
      // A secret file OUTSIDE the workspace, reachable only via an in-tree
      // symlink. Reading through the link would leak it past the root.
      const outside = createTempDir();
      try {
        await writeFile(path.join(outside, "secret.txt"), "EXFIL_MARKER");
        await writeFile(path.join(tmpDir, "normal.txt"), "nothing here");
        await fs.symlink(
          path.join(outside, "secret.txt"),
          path.join(tmpDir, "alias.txt"),
        );

        const backend = new FilesystemBackend({
          rootDir: tmpDir,
          virtualMode: true,
        });
        // Force the non-ripgrep path; that fallback is what this guards.
        vi.spyOn(
          backend as unknown as { ripgrepSearch: () => Promise<null> },
          "ripgrepSearch",
        ).mockResolvedValue(null);

        const result = await backend.grep("EXFIL_MARKER", "/");

        // The marker exists only in the out-of-tree file; the fallback must not
        // read it through the symlink.
        expect(result.matches ?? []).toHaveLength(0);
      } finally {
        await removeDir(outside);
      }
    },
  );
});

/**
 * a symlink under the sandbox root pointing outside it passes
 * resolvePath()'s lexical containment check, so the fs call that follows
 * escapes the root.
 */
describe("FilesystemBackend virtual-mode symlink escape (LC-587)", () => {
  let tmpDir: string;
  let outsideDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
    outsideDir = createTempDir();
  });

  afterEach(async () => {
    await removeDir(tmpDir);
    await removeDir(outsideDir);
  });

  it.skipIf(!CAN_SYMLINK)(
    "read() must not follow an intermediate symlink out of the virtual root",
    async () => {
      await writeFile(path.join(outsideDir, "secret.txt"), "EXFIL_MARKER");
      await fs.symlink(outsideDir, path.join(tmpDir, "link"));

      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.read("/link/secret.txt");

      expect(result.error).toBeDefined();
      expect(result.content ?? "").not.toContain("EXFIL_MARKER");
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "write() must not create a new file outside the virtual root via an intermediate symlink",
    async () => {
      await fs.symlink(outsideDir, path.join(tmpDir, "link"));

      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.write("/link/new.txt", "evil");

      expect(result.error).toBeDefined();
      expect(fsSync.existsSync(path.join(outsideDir, "new.txt"))).toBe(false);
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "edit() must not overwrite an existing file outside the virtual root via an intermediate symlink",
    async () => {
      const targetFile = path.join(outsideDir, "target.txt");
      await writeFile(targetFile, "known content");
      await fs.symlink(outsideDir, path.join(tmpDir, "link"));

      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.edit(
        "/link/target.txt",
        "known content",
        "PWNED",
      );

      expect(result.error).toBeDefined();
      expect(await fs.readFile(targetFile, "utf-8")).toBe("known content");
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "ls() must not list a directory outside the virtual root when the entry itself is a symlink",
    async () => {
      await writeFile(path.join(outsideDir, "secret.txt"), "EXFIL_MARKER");
      await fs.symlink(outsideDir, path.join(tmpDir, "link"));

      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.ls("/link");

      expect(result.files ?? []).toHaveLength(0);
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "write() must reject an escaping symlink even when the rest of the path doesn't exist yet",
    async () => {
      await fs.symlink(outsideDir, path.join(tmpDir, "link"));

      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.write("/link/newsubdir/new.txt", "evil");

      expect(result.error).toBeDefined();
      expect(fsSync.existsSync(path.join(outsideDir, "newsubdir"))).toBe(false);
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "read() must still follow a symlink that resolves inside the virtual root",
    async () => {
      await writeFile(path.join(tmpDir, "real", "real.txt"), "hello");
      await fs.symlink(
        path.join(tmpDir, "real"),
        path.join(tmpDir, "alias"),
        "dir",
      );

      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const result = await backend.read("/alias/real.txt");

      expect(result.error).toBeUndefined();
      expect(result.content).toContain("hello");
    },
  );
});

describe("FilesystemBackend realpath hook", () => {
  let tmpDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tmpDir = createTempDir();
    outsideDir = createTempDir();
    await fs.mkdir(path.join(tmpDir, "secret"));
    await fs.writeFile(path.join(tmpDir, "secret", "key"), "k");
  });

  afterEach(async () => {
    await removeDir(tmpDir);
    await removeDir(outsideDir);
  });

  it("returns plain virtual paths unchanged and collapses dot segments", async () => {
    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    expect(await realpathOf(backend)("/secret/key")).toBe("/secret/key");
    expect(await realpathOf(backend)("/secret/./key")).toBe("/secret/key");
    expect(await realpathOf(backend)("/")).toBe("/");
  });

  it("keeps missing trailing segments as given", async () => {
    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    expect(await realpathOf(backend)("/secret/new/file.txt")).toBe(
      "/secret/new/file.txt",
    );
    expect(await realpathOf(backend)("/secret/key/child")).toBe(
      "/secret/key/child",
    );
  });

  it.skipIf(!CAN_SYMLINK)(
    "follows an intermediate directory symlink",
    async () => {
      await fs.symlink("secret", path.join(tmpDir, "link"));
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });
      expect(await realpathOf(backend)("/link/key")).toBe("/secret/key");
      expect(await realpathOf(backend)("/link/missing.txt")).toBe(
        "/secret/missing.txt",
      );
    },
  );

  it.skipIf(!CAN_SYMLINK)("follows a symlinked leaf file", async () => {
    await fs.symlink(
      path.join("secret", "key"),
      path.join(tmpDir, "alias.txt"),
    );
    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    expect(await realpathOf(backend)("/alias.txt")).toBe("/secret/key");
  });

  it.skipIf(!CAN_SYMLINK)(
    "follows a dangling symlink to the target it would create",
    async () => {
      await fs.symlink(
        path.join("secret", "future"),
        path.join(tmpDir, "dangling"),
      );
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });
      expect(await realpathOf(backend)("/dangling")).toBe("/secret/future");
      expect(await realpathOf(backend)("/dangling/x.txt")).toBe(
        "/secret/future/x.txt",
      );
    },
  );

  it.skipIf(!CAN_SYMLINK)(
    "throws when a symlink resolves outside the virtual root",
    async () => {
      await fs.symlink(outsideDir, path.join(tmpDir, "escape"));
      const backend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });
      await expect(realpathOf(backend)("/escape/x")).rejects.toThrow(
        /outside root/,
      );
    },
  );

  it.skipIf(!CAN_SYMLINK)("throws on a symlink cycle", async () => {
    await fs.symlink("b", path.join(tmpDir, "a"));
    await fs.symlink("a", path.join(tmpDir, "b"));
    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    await expect(realpathOf(backend)("/a/x")).rejects.toThrow();
  });

  it.skipIf(!CAN_SYMLINK)(
    "keeps the configured root form when the root itself is a symlink",
    async () => {
      const rootLink = path.join(outsideDir, "root-link");
      await fs.symlink(tmpDir, rootLink);
      const backend = new FilesystemBackend({ rootDir: rootLink });
      expect(
        await realpathOf(backend)(path.join(rootLink, "secret", "key")),
      ).toBe(toSlashRootedPath(path.join(rootLink, "secret", "key")));
    },
  );
});

describe("toSlashRootedPath", () => {
  it.each([
    ["/a/b", "/a/b"],
    ["/a/C:\\x/b", "/a/C:\\x/b"],
    ["/a/back\\slash", "/a/back\\slash"],
    ["C:\\proj\\foo", "/proj/foo"],
    ["c:/proj/foo", "/proj/foo"],
    ["C:\\", "/"],
    ["\\\\server\\share\\dir\\f", "/dir/f"],
    ["\\\\server\\share", "/"],
  ])("maps %j to %j", (input, expected) => {
    expect(toSlashRootedPath(input)).toBe(expected);
  });

  it.each(["\\\\?\\C:\\x", "\\\\.\\pipe\\x", "C:foo", "\\x", "relative\\x"])(
    "throws for %j",
    (input) => {
      expect(() => toSlashRootedPath(input)).toThrow(/Cannot map/);
    },
  );
});

describe("FilesystemBackend grep fallback is scoped to the requested file", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
  });

  afterEach(async () => {
    await removeDir(tmpDir);
  });

  /** Force the non-ripgrep path, which is what these cases guard. */
  const forceFallback = (backend: FilesystemBackend) => {
    vi.spyOn(
      backend as unknown as { ripgrepSearch: () => Promise<null> },
      "ripgrepSearch",
    ).mockResolvedValue(null);
  };

  it.each([true, false])(
    "returns only the requested file when ripgrep is unavailable (virtualMode=%s)",
    async (virtualMode) => {
      const target = path.join(tmpDir, "target.txt");
      await writeFile(target, "needle target");
      await writeFile(path.join(tmpDir, "sibling.txt"), "needle sibling-only");
      await writeFile(
        path.join(tmpDir, "child", "nested.txt"),
        "needle descendant",
      );

      const backend = new FilesystemBackend({ rootDir: tmpDir, virtualMode });
      forceFallback(backend);

      const result = await backend.grep(
        "needle",
        virtualMode ? "/target.txt" : target,
      );

      expect(result.error).toBeUndefined();
      expect(result.matches).toEqual([
        {
          path: virtualMode ? "/target.txt" : target,
          line: 1,
          text: "needle target",
        },
      ]);
    },
  );

  it("returns no matches when the requested file does not contain the pattern", async () => {
    await writeFile(path.join(tmpDir, "target.txt"), "target only");
    await writeFile(path.join(tmpDir, "sibling.txt"), "needle sibling-only");

    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    forceFallback(backend);

    const result = await backend.grep("needle", "/target.txt");

    expect(result.error).toBeUndefined();
    expect(result.matches).toEqual([]);
  });

  it("still recurses when the path is a directory", async () => {
    await writeFile(path.join(tmpDir, "target.txt"), "needle target");
    await writeFile(path.join(tmpDir, "sibling.txt"), "needle sibling-only");
    await writeFile(
      path.join(tmpDir, "child", "nested.txt"),
      "needle descendant",
    );

    const backend = new FilesystemBackend({
      rootDir: tmpDir,
      virtualMode: true,
    });
    forceFallback(backend);

    const result = await backend.grep("needle", "/");

    expect(result.error).toBeUndefined();
    expect((result.matches ?? []).map((m) => m.path).sort()).toEqual([
      "/child/nested.txt",
      "/sibling.txt",
      "/target.txt",
    ]);
  });
});
