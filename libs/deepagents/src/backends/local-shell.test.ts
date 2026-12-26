import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import * as os from "os";
import { setTimeout as delay } from "node:timers/promises";
import { LocalShellBackend } from "./local-shell.js";

function createTempDir(): string {
  return fsSync.mkdtempSync(path.join(os.tmpdir(), "deepagents-shell-test-"));
}

async function removeDir(dirPath: string) {
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore errors during cleanup
  }
}

describe("LocalShellBackend", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
  });

  afterEach(async () => {
    await removeDir(tmpDir);
  });

  describe("initialization", () => {
    it("should initialize correctly with defaults", () => {
      const backend = new LocalShellBackend({ rootDir: tmpDir });

      expect(backend.id).toMatch(/^local-[0-9a-f]{8}$/);
      expect(backend.isInitialized).toBe(false);
    });

    it("should generate unique IDs", () => {
      const backend1 = new LocalShellBackend({ rootDir: tmpDir });
      const backend2 = new LocalShellBackend({ rootDir: tmpDir });

      expect(backend1.id).not.toBe(backend2.id);
    });

    it("should create rootDir on initialize()", async () => {
      const newDir = path.join(tmpDir, "nested", "subdir");
      const backend = new LocalShellBackend({ rootDir: newDir });

      expect(fsSync.existsSync(newDir)).toBe(false);

      await backend.initialize();

      expect(backend.isInitialized).toBe(true);
      expect(fsSync.existsSync(newDir)).toBe(true);
      expect(fsSync.statSync(newDir).isDirectory()).toBe(true);
    });

    it("should be safe to initialize when rootDir already exists", async () => {
      const backend = new LocalShellBackend({ rootDir: tmpDir });
      await backend.initialize();

      expect(backend.isInitialized).toBe(true);
    });

    it("should throw on double initialization", async () => {
      const backend = new LocalShellBackend({ rootDir: tmpDir });
      await backend.initialize();

      await expect(backend.initialize()).rejects.toThrow("already initialized");
    });

    it("should create and initialize via static create()", async () => {
      const newDir = path.join(tmpDir, "via-create");
      const backend = await LocalShellBackend.create({ rootDir: newDir });

      expect(backend.isInitialized).toBe(true);
      expect(fsSync.existsSync(newDir)).toBe(true);
    });

    it("should expose isRunning as alias for isInitialized", async () => {
      const backend = new LocalShellBackend({ rootDir: tmpDir });
      expect(backend.isRunning).toBe(false);

      await backend.initialize();
      expect(backend.isRunning).toBe(true);
    });

    it("should set isRunning to false after close()", async () => {
      const backend = await LocalShellBackend.create({ rootDir: tmpDir });
      expect(backend.isRunning).toBe(true);

      await backend.close();
      expect(backend.isRunning).toBe(false);
      expect(backend.isInitialized).toBe(false);
    });
  });

  describe("execute", () => {
    it("should execute a simple command", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        inheritEnv: true,
      });

      const result = await backend.execute("echo 'Hello World'");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Hello World");
      expect(result.truncated).toBe(false);
    });

    it("should handle failing commands", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        inheritEnv: true,
      });

      const result = await backend.execute("cat nonexistent_file.txt");

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("[stderr]");
      expect(result.output).toContain("Exit code:");
    });

    it("should execute in the specified working directory", async () => {
      fsSync.writeFileSync(path.join(tmpDir, "test.txt"), "test content");

      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        inheritEnv: true,
      });

      const result = await backend.execute("cat test.txt");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("test content");
    });

    it("should return an error for empty command", async () => {
      const backend = new LocalShellBackend({ rootDir: tmpDir });

      const result = await backend.execute("");

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("must be a non-empty string");
    });

    it("should report spawn errors", async () => {
      const backend = new LocalShellBackend({
        rootDir: path.join(tmpDir, "missing"),
      });

      const result = await backend.execute("echo test");

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("Error executing command:");
      expect(result.truncated).toBe(false);
    });

    it("should timeout long-running commands", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        timeout: 1,
        inheritEnv: true,
      });

      const result = await backend.execute("sleep 5");

      expect(result.exitCode).toBe(124);
      expect(result.output).toContain("timed out");
    });

    it.each([
      { redirectOutput: false, ignoreSigterm: false },
      { redirectOutput: true, ignoreSigterm: false },
      { redirectOutput: false, ignoreSigterm: true },
      { redirectOutput: true, ignoreSigterm: true },
    ])(
      "should stop descendants on timeout (redirected: $redirectOutput, ignores SIGTERM: $ignoreSigterm)",
      async ({ redirectOutput, ignoreSigterm }) => {
        const backend = new LocalShellBackend({
          rootDir: tmpDir,
          timeout: 1,
          inheritEnv: true,
        });
        const pidPath = path.join(tmpDir, "worker.pid");
        const markerPath = path.join(tmpDir, "late.txt");
        await fs.writeFile(
          path.join(tmpDir, "worker.cjs"),
          `const fs = require("node:fs");
${ignoreSigterm ? 'process.on("SIGTERM", () => {});' : ""}
fs.writeFileSync("worker.pid", String(process.pid));
setTimeout(() => fs.writeFileSync("late.txt", "unexpected write"), 4000);
`,
        );
        const redirect = redirectOutput
          ? ` > ${process.platform === "win32" ? "NUL" : "/dev/null"} 2>&1`
          : "";
        // Keep the shell alive so that the Node process remains its child.
        const suffix = process.platform === "win32" ? " & rem done" : "; :";
        const started = performance.now();
        try {
          const result = await backend.execute(
            `"${process.execPath}" worker.cjs${redirect}${suffix}`,
          );
          const elapsed = performance.now() - started;
          expect(fsSync.existsSync(pidPath)).toBe(true);
          // Observe a full worker lifetime even if its startup was delayed.
          await delay(4300);

          expect.soft(result.exitCode).toBe(124);
          expect.soft(result.output).toContain("timed out");
          expect.soft(elapsed).toBeLessThan(3000);
          expect.soft(fsSync.existsSync(markerPath)).toBe(false);
        } finally {
          // Only clean up the finite worker created by this test, including on failure.
          if (fsSync.existsSync(pidPath)) {
            const pid = Number(await fs.readFile(pidPath, "utf-8"));
            try {
              process.kill(pid, "SIGKILL");
            } catch (error) {
              expect(error).toHaveProperty("code", "ESRCH");
            }
          }
          await backend.close();
        }
      },
    );

    it("should truncate large output", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        maxOutputBytes: 100,
        inheritEnv: true,
      });

      const result = await backend.execute("seq 1 1000");

      expect(result.truncated).toBe(true);
      expect(result.output).toContain("Output truncated");
    });

    it("should prefix stderr lines with [stderr]", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        inheritEnv: true,
      });

      const result = await backend.execute("echo 'error message' >&2");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("[stderr]");
      expect(result.output).toContain("error message");
    });
  });

  describe("environment variables", () => {
    it("should pass custom environment variables to commands", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        env: { CUSTOM_VAR: "custom_value", PATH: process.env.PATH ?? "" },
      });

      const result = await backend.execute(
        'node -e "process.stdout.write(process.env.CUSTOM_VAR || \\"\\")"',
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("custom_value");
    });

    it("should inherit parent environment when inheritEnv is true", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        inheritEnv: true,
      });

      const result = await backend.execute(
        'node -e "process.stdout.write(process.env.PATH || \\"\\")"',
      );

      expect(result.exitCode).toBe(0);
      expect(result.output.trim().length).toBeGreaterThan(0);
    });

    it("should start with empty environment by default", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        env: { PATH: process.env.PATH ?? "" },
      });

      const result = await backend.execute(
        "node -e \"process.stdout.write('CUSTOM_VAR is: ' + (process.env.CUSTOM_VAR || ''))\"",
      );

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("CUSTOM_VAR is: ");
      expect(result.output).not.toContain("CUSTOM_VAR is: something");
    });
  });

  describe("filesystem integration", () => {
    it("should work alongside inherited filesystem operations", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const writeResult = await backend.write("/test.txt", "Hello\nWorld\n");
      expect(writeResult.error).toBeUndefined();
      expect(writeResult.path).toBe("/test.txt");

      const content = await backend.read("/test.txt");
      expect(content.error).toBeUndefined();
      expect(content.content).toContain("Hello");
      expect(content.content).toContain("World");

      const editResult = await backend.edit("/test.txt", "World", "Universe");
      expect(editResult.error).toBeUndefined();
      expect(editResult.occurrences).toBe(1);

      const updated = await backend.read("/test.txt");
      expect(updated.error).toBeUndefined();
      expect(updated.content).toContain("Universe");
      expect(updated.content).not.toContain("World");
    });

    it("should allow shell and filesystem operations together", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
        inheritEnv: true,
      });

      await backend.write("/script.sh", "#!/bin/bash\necho 'Script output'");

      await backend.execute("chmod +x script.sh");
      const result = await backend.execute("bash script.sh");

      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("Script output");

      await backend.execute("echo 'Shell created' > shell_file.txt");

      const content = await backend.read("/shell_file.txt");
      expect(content.error).toBeUndefined();
      expect(content.content).toContain("Shell created");
    });

    it("should list directory contents", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      await backend.write("/file1.txt", "content1");
      await backend.write("/file2.txt", "content2");

      const files = await backend.ls("/");
      expect(files.error).toBeUndefined();

      expect(files.files!.length).toBe(2);
      const paths = files.files!.map((f) => f.path);
      expect(paths).toContain("/file1.txt");
      expect(paths).toContain("/file2.txt");
    });

    it("should support grep", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      await backend.write("/file1.txt", "TODO: implement this");
      await backend.write("/file2.txt", "DONE: completed");

      const result = await backend.grep("TODO");

      expect(result.error).toBeUndefined();
      expect(result.matches!.length).toBe(1);
      expect(result.matches![0].text).toBe("TODO: implement this");
    });

    it("should return ReadRawResult from readRaw", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      await backend.write("/test.txt", "hello\nworld");

      const raw = await backend.readRaw("/test.txt");
      expect(raw.error).toBeUndefined();
      expect(raw.data).toBeDefined();
      expect(typeof raw.data!.content).toBe("string");
      expect(raw.data!.content).toContain("hello");
      expect((raw.data as any).mimeType).toBe("text/plain");
      expect(raw.data!.created_at).toBeDefined();
      expect(raw.data!.modified_at).toBeDefined();
    });

    it("should return ReadRawResult error for missing file", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      await expect(backend.readRaw("/nonexistent.txt")).rejects.toThrow();
    });

    it("should support glob", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      await backend.write("/file1.txt", "content");
      await backend.write("/file2.py", "content");
      await backend.write("/file3.txt", "content");

      const txtFiles = await backend.glob("*.txt");
      expect(txtFiles.error).toBeUndefined();

      expect(txtFiles.files!.length).toBe(2);
      const paths = txtFiles.files!.map((f) => f.path);
      expect(paths).toContain("/file1.txt");
      expect(paths).toContain("/file3.txt");
      expect(paths).not.toContain("/file2.py");
    });

    it("returns glob paths from the root, not the search directory", async () => {
      // Permission rules are matched against these paths, so a match under
      // /a must come back as /a/..., never as /... .
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });
      await backend.write("/a/secret.pem", "content");

      const result = await backend.glob("*", "/a");
      expect(result.error).toBeUndefined();
      expect(result.files!.map((f) => f.path)).toEqual(["/a/secret.pem"]);
    });

    it("returns absolute ls and glob paths in non-virtual mode", async () => {
      const backend = new LocalShellBackend({ rootDir: tmpDir });
      await backend.write(path.join(tmpDir, "a", "b.txt"), "content");

      const ls = await backend.ls(path.join(tmpDir, "a"));
      expect(ls.files!.map((f) => f.path)).toEqual([
        path.join(tmpDir, "a", "b.txt"),
      ]);

      const glob = await backend.glob("*.txt", path.join(tmpDir, "a"));
      expect(glob.files!.map((f) => f.path)).toEqual([
        path.join(tmpDir, "a", "b.txt"),
      ]);
    });
  });

  describe("virtual mode", () => {
    it("should preserve absolute path behavior when virtualMode is false", async () => {
      const outsidePath = path.join(
        os.tmpdir(),
        `deepagents-local-shell-legacy-${Date.now()}.txt`,
      );

      try {
        const backend = new LocalShellBackend({
          rootDir: tmpDir,
          virtualMode: false,
        });

        const writeResult = await backend.write(outsidePath, "legacy mode");
        expect(writeResult.error).toBeUndefined();
        expect(fsSync.existsSync(outsidePath)).toBe(true);
        expect(
          fsSync.existsSync(path.join(tmpDir, path.basename(outsidePath))),
        ).toBe(false);
      } finally {
        await fs.rm(outsidePath, { force: true });
      }
    });

    it("should restrict filesystem paths but not shell commands", async () => {
      const backend = new LocalShellBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });

      const content = await backend.read("/../etc/passwd");
      expect(content.error).toContain("not allowed");

      const result = await backend.execute("cat /etc/passwd");
      expect(result).toBeDefined();
      expect(typeof result.exitCode).toBe("number");
    });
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

describe("LocalShellBackend symlink cycle handling", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
  });

  afterEach(async () => {
    await removeDir(tmpDir);
  });

  it.skipIf(!CAN_SYMLINK)(
    "glob does not descend into a directory symlink cycle",
    async () => {
      await fs.mkdir(path.join(tmpDir, "sub"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "real.txt"), "x", "utf-8");
      await fs.writeFile(path.join(tmpDir, "sub", "inner.txt"), "x", "utf-8");
      // symlink -> file (must be reported as a file)
      await fs.symlink(
        path.join(tmpDir, "real.txt"),
        path.join(tmpDir, "alias.txt"),
      );
      // symlink -> dir (must be listed as a directory, but not descended into)
      await fs.symlink(path.join(tmpDir, "sub"), path.join(tmpDir, "linkdir"));
      // self-referential cycle (must not be descended into)
      await fs.symlink(".", path.join(tmpDir, "sub", "sub"));

      const backend = new LocalShellBackend({ rootDir: tmpDir });
      const result = await backend.glob("**/*", tmpDir);

      expect(result.error).toBeUndefined();
      const files = result.files!;
      const filePaths = files.filter((f) => !f.is_dir).map((f) => f.path);
      const dirPaths = files.filter((f) => f.is_dir).map((f) => f.path);

      // Real files and the symlink-to-file are all reported as files.
      expect(filePaths.some((p) => p.endsWith("real.txt"))).toBe(true);
      expect(filePaths.some((p) => p.endsWith("inner.txt"))).toBe(true);
      expect(filePaths.some((p) => p.endsWith("alias.txt"))).toBe(true);
      // The symlinked directory is listed...
      expect(dirPaths.some((p) => p.endsWith("linkdir"))).toBe(true);
      // ...but nothing is reached *through* it or through the cycle.
      expect(filePaths.some((p) => /linkdir[\\/]/.test(p))).toBe(false);
      expect(filePaths.some((p) => /sub[\\/]sub[\\/]/.test(p))).toBe(false);
    },
  );
});
