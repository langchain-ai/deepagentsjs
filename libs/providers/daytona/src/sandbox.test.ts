import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DaytonaSandbox, DaytonaSandboxError } from "./index.js";

// Create mock objects at module level for access in tests
const mockSandbox = {
  id: "mock-sandbox-id",
  process: {
    executeCommand: vi.fn(),
  },
  fs: {
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    createFolder: vi.fn(),
  },
  delete: vi.fn(),
  stop: vi.fn(),
  start: vi.fn(),
  getWorkDir: vi.fn().mockResolvedValue("/home/daytona"),
  getUserHomeDir: vi.fn().mockResolvedValue("/home/daytona"),
};

const mockDaytonaInstance = {
  create: vi.fn().mockResolvedValue(mockSandbox),
  get: vi.fn().mockResolvedValue(mockSandbox),
  list: vi.fn(),
  delete: vi.fn().mockResolvedValue(undefined),
};

async function* asyncIterator<T>(items: T[]): AsyncIterableIterator<T> {
  for (const item of items) {
    yield item;
  }
}

// Mock the Daytona SDK with a proper class
vi.mock("@daytona/sdk", () => {
  return {
    Daytona: class MockDaytona {
      v0 = mockDaytonaInstance;
    },
  };
});

describe("DaytonaSandbox", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.DAYTONA_API_KEY = "test-api-key";
    delete process.env.DAYTONA_API_URL;
    vi.clearAllMocks();
    mockSandbox.process.executeCommand.mockResolvedValue({
      result: "",
      exitCode: 0,
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("constructor", () => {
    it("should create instance with default options", () => {
      const sandbox = new DaytonaSandbox();
      expect(sandbox).toBeInstanceOf(DaytonaSandbox);
      expect(sandbox.id).toMatch(/^daytona-sandbox-/);
    });

    it("should create instance with custom options", () => {
      const sandbox = new DaytonaSandbox({
        language: "python",
        timeout: 600,
      });
      expect(sandbox).toBeInstanceOf(DaytonaSandbox);
    });

    it("should not be running before initialization", () => {
      const sandbox = new DaytonaSandbox();
      expect(sandbox.isRunning).toBe(false);
    });
  });

  describe("sandbox property", () => {
    it("should throw when accessed before initialization", () => {
      const sandbox = new DaytonaSandbox();
      expect(() => sandbox.sandbox).toThrow(DaytonaSandboxError);
      expect(() => sandbox.sandbox).toThrow("Sandbox not initialized");
    });
  });

  describe("initialize", () => {
    it("should initialize the sandbox", async () => {
      const sandbox = new DaytonaSandbox();
      await sandbox.initialize();

      expect(sandbox.isRunning).toBe(true);
      expect(sandbox.id).toBe("mock-sandbox-id");
    });

    it("should throw when initialized twice", async () => {
      const sandbox = new DaytonaSandbox();
      await sandbox.initialize();

      await expect(sandbox.initialize()).rejects.toThrow(
        "Sandbox is already initialized",
      );
    });

    it("should throw on authentication failure", async () => {
      delete process.env.DAYTONA_API_KEY;
      const sandbox = new DaytonaSandbox();

      await expect(sandbox.initialize()).rejects.toThrow(
        "Failed to authenticate with Daytona",
      );
    });

    it("should name the reason when the API URL is not Daytona Cloud", async () => {
      process.env.DAYTONA_API_URL = "https://self-hosted.example.com/api";
      const sandbox = new DaytonaSandbox();

      await expect(sandbox.initialize()).rejects.toThrow(
        "Custom Daytona API URLs are not supported",
      );
      expect(mockDaytonaInstance.create).not.toHaveBeenCalled();
    });

    it("should pass the target region on create", async () => {
      await DaytonaSandbox.create({ target: "eu" });

      expect(mockDaytonaInstance.create).toHaveBeenCalledWith(
        expect.objectContaining({ target: "eu" }),
      );
    });
  });

  describe("static create", () => {
    it("should create and initialize sandbox in one step", async () => {
      const sandbox = await DaytonaSandbox.create();

      expect(sandbox).toBeInstanceOf(DaytonaSandbox);
      expect(sandbox.isRunning).toBe(true);
      expect(sandbox.id).toBe("mock-sandbox-id");
    });

    it("should pass options to constructor", async () => {
      await DaytonaSandbox.create({
        language: "python",
        image: "python:3.12",
        resources: { cpu: 4, memory: 8 },
        autoArchiveInterval: 60,
        autoDeleteInterval: 120,
      });

      expect(mockDaytonaInstance.create).toHaveBeenCalledWith(
        expect.objectContaining({
          language: "python",
          image: "python:3.12",
          resources: { cpu: 4, memory: 8 },
          autoArchiveInterval: 60,
          autoDeleteInterval: 120,
        }),
      );
    });

    it("should pass archive and delete intervals for snapshot sandboxes", async () => {
      await DaytonaSandbox.create({
        language: "typescript",
        snapshot: "my-snapshot-name",
        autoArchiveInterval: 60,
        autoDeleteInterval: 60,
      });

      expect(mockDaytonaInstance.create).toHaveBeenCalledWith(
        expect.objectContaining({
          language: "typescript",
          snapshot: "my-snapshot-name",
          autoArchiveInterval: 60,
          autoDeleteInterval: 60,
        }),
      );
    });
  });

  describe("execute", () => {
    it("should execute command and return result", async () => {
      mockSandbox.process.executeCommand.mockResolvedValueOnce({
        result: "Hello World\n",
        exitCode: 0,
      });

      const sandbox = await DaytonaSandbox.create();
      const result = await sandbox.execute('echo "Hello World"');

      expect(result).toEqual({
        output: "Hello World\n",
        exitCode: 0,
        truncated: false,
      });
    });

    it("should use the default timeout when no per-call timeout is given", async () => {
      const sandbox = await DaytonaSandbox.create({ timeout: 120 });
      await sandbox.execute("ls");

      expect(mockSandbox.process.executeCommand).toHaveBeenLastCalledWith(
        "ls",
        undefined,
        undefined,
        120,
      );
    });

    it("should pass a per-call timeout to the SDK", async () => {
      const sandbox = await DaytonaSandbox.create({ timeout: 120 });
      await sandbox.execute("make build", { timeout: 600 });

      expect(mockSandbox.process.executeCommand).toHaveBeenLastCalledWith(
        "make build",
        undefined,
        undefined,
        600,
      );
    });

    it("should handle non-zero exit codes", async () => {
      mockSandbox.process.executeCommand.mockResolvedValueOnce({
        result: "Command not found\n",
        exitCode: 127,
      });

      const sandbox = await DaytonaSandbox.create();
      const result = await sandbox.execute("nonexistent-command");

      expect(result.exitCode).toBe(127);
    });

    it("should throw on timeout", async () => {
      mockSandbox.process.executeCommand.mockRejectedValueOnce(
        new Error("Command timeout exceeded"),
      );

      const sandbox = await DaytonaSandbox.create();

      await expect(sandbox.execute("sleep 1000")).rejects.toThrow(
        "Command timed out",
      );
    });
  });

  describe("uploadFiles", () => {
    it("should upload files successfully", async () => {
      mockSandbox.fs.uploadFile.mockResolvedValue(undefined);
      mockSandbox.fs.createFolder.mockResolvedValue(undefined);

      const sandbox = await DaytonaSandbox.create();
      const encoder = new TextEncoder();

      const results = await sandbox.uploadFiles([
        ["test.txt", encoder.encode("Hello World")],
        ["src/main.ts", encoder.encode("console.log('Hi')")],
      ]);

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ path: "test.txt", error: null });
      expect(results[1]).toEqual({ path: "src/main.ts", error: null });
    });

    it("should create parent directories idempotently", async () => {
      mockSandbox.fs.uploadFile.mockResolvedValue(undefined);
      mockSandbox.fs.createFolder.mockResolvedValue(undefined);

      const sandbox = await DaytonaSandbox.create();
      const encoder = new TextEncoder();

      const results = await sandbox.uploadFiles([
        ["src/file1.txt", encoder.encode("Hello World")],
        ["src/file2.txt", encoder.encode("Hello Again")],
      ]);

      expect(results[0]).toEqual({ path: "src/file1.txt", error: null });
      expect(results[1]).toEqual({ path: "src/file2.txt", error: null });
      expect(mockSandbox.process.executeCommand).toHaveBeenCalledTimes(2);
      expect(mockSandbox.process.executeCommand.mock.calls[0][0]).toContain(
        "mkdir -p 'src'",
      );
      expect(mockSandbox.fs.createFolder).not.toHaveBeenCalled();
    });

    it("should handle upload errors", async () => {
      mockSandbox.fs.uploadFile.mockRejectedValueOnce(
        new Error("Permission denied"),
      );

      const sandbox = await DaytonaSandbox.create();
      const encoder = new TextEncoder();

      const results = await sandbox.uploadFiles([
        ["protected/file.txt", encoder.encode("content")],
      ]);

      expect(results[0].error).toBe("permission_denied");
    });
  });

  describe("downloadFiles", () => {
    it("should download files successfully", async () => {
      const content = Buffer.from("Hello World");
      mockSandbox.fs.downloadFile.mockResolvedValueOnce(content);

      const sandbox = await DaytonaSandbox.create();
      const results = await sandbox.downloadFiles(["test.txt"]);

      expect(results).toHaveLength(1);
      expect(results[0].path).toBe("test.txt");
      expect(results[0].content).toBeInstanceOf(Uint8Array);
      expect(new TextDecoder().decode(results[0].content!)).toBe("Hello World");
    });

    it("should handle file not found", async () => {
      mockSandbox.fs.downloadFile.mockRejectedValueOnce(
        new Error("File not found"),
      );

      const sandbox = await DaytonaSandbox.create();
      const results = await sandbox.downloadFiles(["missing.txt"]);

      expect(results[0].content).toBeNull();
      expect(results[0].error).toBe("file_not_found");
    });
  });

  describe("lifecycle methods", () => {
    it("should stop sandbox", async () => {
      const sandbox = await DaytonaSandbox.create();
      await sandbox.stop();

      expect(mockSandbox.stop).toHaveBeenCalled();
    });

    it("should start sandbox", async () => {
      const sandbox = await DaytonaSandbox.create();
      await sandbox.start();

      expect(mockSandbox.start).toHaveBeenCalled();
    });

    it("should close and delete sandbox", async () => {
      const sandbox = await DaytonaSandbox.create();
      await sandbox.close();

      expect(mockSandbox.delete).toHaveBeenCalled();
      expect(sandbox.isRunning).toBe(false);
    });

    it("should get working directory", async () => {
      const sandbox = await DaytonaSandbox.create();
      const workDir = await sandbox.getWorkDir();

      expect(workDir).toBe("/home/daytona");
    });

    it("should get user home directory", async () => {
      const sandbox = await DaytonaSandbox.create();
      const homeDir = await sandbox.getUserHomeDir();

      expect(homeDir).toBe("/home/daytona");
    });
  });

  describe("static connect", () => {
    it("should connect to existing sandbox", async () => {
      const sandbox = await DaytonaSandbox.connect("existing-sandbox-id");

      expect(sandbox).toBeInstanceOf(DaytonaSandbox);
      expect(sandbox.isRunning).toBe(true);
    });

    it("should throw when sandbox not found", async () => {
      mockDaytonaInstance.get.mockRejectedValueOnce(new Error("Not found"));

      await expect(
        DaytonaSandbox.connect("nonexistent-sandbox"),
      ).rejects.toThrow("Sandbox not found");
    });
  });

  describe("static deleteAll", () => {
    it("should delete sandboxes returned by async iterable list", async () => {
      const labels = { purpose: "test" };
      const sandboxes = [{ id: "sandbox-1" }, { id: "sandbox-2" }];
      mockDaytonaInstance.list.mockReturnValueOnce(asyncIterator(sandboxes));

      const deleted = await DaytonaSandbox.deleteAll(labels);

      expect(mockDaytonaInstance.list).toHaveBeenCalledWith({ labels });
      expect(mockDaytonaInstance.delete).toHaveBeenCalledTimes(2);
      expect(mockDaytonaInstance.delete).toHaveBeenNthCalledWith(
        1,
        sandboxes[0],
      );
      expect(mockDaytonaInstance.delete).toHaveBeenNthCalledWith(
        2,
        sandboxes[1],
      );
      expect(deleted).toBe(2);
    });

    it("should return zero when list is empty", async () => {
      mockDaytonaInstance.list.mockReturnValueOnce(asyncIterator([]));

      const deleted = await DaytonaSandbox.deleteAll({ purpose: "test" });

      expect(mockDaytonaInstance.delete).not.toHaveBeenCalled();
      expect(deleted).toBe(0);
    });
  });
});

describe("DaytonaSandboxError", () => {
  it("should create error with message and code", () => {
    const error = new DaytonaSandboxError("Test error", "NOT_INITIALIZED");

    expect(error.message).toBe("Test error");
    expect(error.code).toBe("NOT_INITIALIZED");
    expect(error.name).toBe("DaytonaSandboxError");
  });

  it("should preserve cause", () => {
    const cause = new Error("Original error");
    const error = new DaytonaSandboxError("Wrapper", "COMMAND_FAILED", cause);

    expect(error.cause).toBe(cause);
  });

  it("should be instanceof Error", () => {
    const error = new DaytonaSandboxError("Test", "NOT_INITIALIZED");
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DaytonaSandboxError);
  });
});
