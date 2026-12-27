/**
 * Unit tests for the Logger utility
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { Logger, createLogger, nullLogger } from "./logger.js";

describe("Logger", () => {
  let tempDir: string;
  let logFilePath: string;

  beforeEach(() => {
    // Create temp directory for log files
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "deepagents-test-"));
    logFilePath = path.join(tempDir, "test.log");
    vi.clearAllMocks();
  });

  afterEach(() => {
    // Cleanup temp directory
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe("constructor", () => {
    it("should create logger with default options", () => {
      const logger = new Logger();
      expect(logger.isEnabled()).toBe(false);
      expect(logger.hasFileLogging()).toBe(false);
    });

    it("should enable debug logging when debug=true", () => {
      const logger = new Logger({ debug: true });
      expect(logger.isEnabled()).toBe(true);
    });

    it("should enable file logging when logFile is provided", () => {
      const logger = new Logger({ logFile: logFilePath });
      expect(logger.isEnabled()).toBe(true);
      expect(logger.hasFileLogging()).toBe(true);
      expect(logger.getLogFilePath()).toBe(logFilePath);
    });

    it("should create log file directory if it doesn't exist", () => {
      const nestedPath = path.join(tempDir, "nested", "dir", "test.log");
      const logger = new Logger({ logFile: nestedPath });
      expect(logger.hasFileLogging()).toBe(true);
      expect(fs.existsSync(path.dirname(nestedPath))).toBe(true);
    });

    it.skipIf(process.platform === "win32")(
      "should refuse to follow a symlink at the log file path",
      () => {
        const outsideDir = fs.mkdtempSync(
          path.join(os.tmpdir(), "deepagents-outside-"),
        );
        const outsideTarget = path.join(outsideDir, "victim.txt");
        fs.writeFileSync(outsideTarget, "untouched\n", "utf8");
        const symlinkLog = path.join(tempDir, "evil.log");
        fs.symlinkSync(outsideTarget, symlinkLog);

        const consoleSpy = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});
        try {
          const logger = new Logger({ logFile: symlinkLog });
          logger.log("should not escape");
          expect(logger.hasFileLogging()).toBe(false);
          expect(fs.readFileSync(outsideTarget, "utf8")).toBe("untouched\n");
        } finally {
          consoleSpy.mockRestore();
          fs.rmSync(outsideDir, { recursive: true, force: true });
        }
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a relative log path traversing a workspace symlink outside cwd",
      () => {
        const outsideDir = fs.mkdtempSync(
          path.join(os.tmpdir(), "deepagents-outside-dir-"),
        );
        const outsideTarget = path.join(outsideDir, "escaped.log");
        fs.writeFileSync(outsideTarget, "original\n", "utf8");
        const linkedSubdir = path.join(tempDir, "linked-logs");
        fs.symlinkSync(outsideDir, linkedSubdir);

        const prevCwd = process.cwd();
        const consoleSpy = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});
        try {
          process.chdir(tempDir);
          const logger = new Logger({
            logFile: path.join("linked-logs", "escaped.log"),
          });
          logger.log("should not leak");
          expect(logger.hasFileLogging()).toBe(false);
          expect(fs.readFileSync(outsideTarget, "utf8")).toBe("original\n");
        } finally {
          process.chdir(prevCwd);
          consoleSpy.mockRestore();
          fs.rmSync(outsideDir, { recursive: true, force: true });
        }
      },
    );

    it.skipIf(process.platform === "win32")(
      "should create new log files with owner-only 0600 permissions",
      async () => {
        const logger = new Logger({ logFile: logFilePath });
        logger.log("private log line");
        await logger.close();
        const mode = fs.statSync(logFilePath).mode & 0o777;
        expect(mode).toBe(0o600);
      },
    );
  });

  describe("logging methods", () => {
    it("should log to stderr when debug=true", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({ debug: true });

      logger.log("test message");

      expect(consoleSpy).toHaveBeenCalled();
      expect(consoleSpy.mock.calls[0][0]).toContain("test message");
      consoleSpy.mockRestore();
    });

    it("should not log to stderr when debug=false", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({ debug: false });

      logger.log("test message");

      expect(consoleSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it("should log errors to stderr even when debug=false", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({ debug: false });

      logger.error("error message");

      // Errors should still be logged
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it("should write to file when logFile is provided", async () => {
      const logger = new Logger({ logFile: logFilePath });

      logger.log("file message");
      await logger.close();

      const content = fs.readFileSync(logFilePath, "utf8");
      expect(content).toContain("file message");
    });

    it("should include timestamps in file logs", async () => {
      const logger = new Logger({ logFile: logFilePath });

      logger.log("timestamp test");
      await logger.close();

      const content = fs.readFileSync(logFilePath, "utf8");
      // ISO timestamp format
      expect(content).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    });

    it("should use custom prefix", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({
        debug: true,
        prefix: "[custom-prefix]",
      });

      logger.log("test");

      expect(consoleSpy.mock.calls[0][0]).toContain("[custom-prefix]");
      consoleSpy.mockRestore();
    });
  });

  describe("log levels", () => {
    it("should support info level", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({ debug: true });

      logger.info("info message");

      expect(consoleSpy.mock.calls[0][0]).toContain("[INFO]");
      consoleSpy.mockRestore();
    });

    it("should support warn level", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({ debug: true });

      logger.warn("warning message");

      expect(consoleSpy.mock.calls[0][0]).toContain("[WARN]");
      consoleSpy.mockRestore();
    });

    it("should support error level", () => {
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = new Logger({ debug: true });

      logger.error("error message");

      expect(consoleSpy.mock.calls[0][0]).toContain("[ERROR]");
      consoleSpy.mockRestore();
    });

    it("should format Error objects with stack trace", async () => {
      const logger = new Logger({ logFile: logFilePath });
      const error = new Error("test error");

      logger.error(error);
      await logger.close();

      const content = fs.readFileSync(logFilePath, "utf8");
      expect(content).toContain("test error");
      expect(content).toContain("Error:");
    });

    it("should stringify objects", async () => {
      const logger = new Logger({ logFile: logFilePath });

      logger.log({ key: "value", nested: { a: 1 } });
      await logger.close();

      const content = fs.readFileSync(logFilePath, "utf8");
      expect(content).toContain('"key"');
      expect(content).toContain('"value"');
    });
  });

  describe("close", () => {
    it("should write shutdown message on close", async () => {
      const logger = new Logger({ logFile: logFilePath });

      logger.log("before close");
      await logger.close();

      const content = fs.readFileSync(logFilePath, "utf8");
      expect(content).toContain("Shutting down");
    });

    it("should be safe to call close multiple times", async () => {
      const logger = new Logger({ logFile: logFilePath });

      await logger.close();
      await expect(logger.close()).resolves.not.toThrow();
    });
  });

  describe("flush", () => {
    it("should flush pending writes", async () => {
      const logger = new Logger({ logFile: logFilePath });

      logger.log("flush test");
      await logger.flush();
      await logger.close();

      const content = fs.readFileSync(logFilePath, "utf8");
      expect(content).toContain("flush test");
    });
  });
});

describe("createLogger", () => {
  it("should create a logger instance", () => {
    const logger = createLogger({ debug: true });
    expect(logger).toBeInstanceOf(Logger);
  });

  it("should pass options to Logger", () => {
    const logger = createLogger({ debug: true, prefix: "[test]" });
    expect(logger.isEnabled()).toBe(true);
  });
});

describe("nullLogger", () => {
  it("should have all logger methods", () => {
    expect(typeof nullLogger.log).toBe("function");
    expect(typeof nullLogger.info).toBe("function");
    expect(typeof nullLogger.warn).toBe("function");
    expect(typeof nullLogger.error).toBe("function");
    expect(typeof nullLogger.close).toBe("function");
  });

  it("should return false for isEnabled", () => {
    expect(nullLogger.isEnabled()).toBe(false);
  });

  it("should return false for hasFileLogging", () => {
    expect(nullLogger.hasFileLogging()).toBe(false);
  });

  it("should return null for getLogFilePath", () => {
    expect(nullLogger.getLogFilePath()).toBeNull();
  });

  it("should not throw when called", () => {
    expect(() => nullLogger.log("test")).not.toThrow();
    expect(() => nullLogger.error("test")).not.toThrow();
  });
});
