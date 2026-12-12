import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { InMemoryStore } from "@langchain/langgraph-checkpoint";
import { getCurrentTaskInput } from "@langchain/langgraph";

import { CompositeBackend } from "./composite.js";
import { StateBackend } from "./state.js";
import { StoreBackend } from "./store.js";
import { FilesystemBackend } from "./filesystem.js";
import type {
  BackendRuntime,
  ExecuteResponse,
  FileDownloadResponse,
  FileUploadResponse,
  GlobResult,
  LsResult,
  ReadRawResult,
  SandboxBackendProtocolV2,
  BackendProtocolV2,
  GrepResult,
  ReadResult,
  WriteResult,
  EditResult,
} from "./protocol.js";
import { isSandboxBackend } from "./protocol.js";
import { getRealpath } from "./realpath.js";
/** The internal realpath hook, asserted present. */
const realpathOf = (backend: object) => getRealpath(backend)!;

/**
 * Mock sandbox backend for testing execute delegation
 */
class MockSandboxBackend implements SandboxBackendProtocolV2 {
  readonly id = "mock-sandbox";
  public lastCommand: string | null = null;

  async execute(command: string): Promise<ExecuteResponse> {
    this.lastCommand = command;
    return { output: `Executed: ${command}`, exitCode: 0, truncated: false };
  }

  ls(): LsResult {
    return { files: [] };
  }
  read(): ReadResult {
    return { content: "" };
  }
  readRaw(): ReadRawResult {
    return {
      data: {
        content: "",
        mimeType: "text/plain",
        created_at: "",
        modified_at: "",
      },
    };
  }
  grep(): GrepResult {
    return { matches: [] };
  }
  glob(): GlobResult {
    return { files: [] };
  }
  write(): WriteResult {
    return { path: "" };
  }
  edit(): EditResult {
    return { path: "" };
  }
  uploadFiles(files: Array<[string, Uint8Array]>): FileUploadResponse[] {
    return files.map(([path]) => ({ path, error: null }));
  }
  downloadFiles(paths: string[]): FileDownloadResponse[] {
    return paths.map((path) => ({
      path,
      content: new Uint8Array(),
      error: null,
    }));
  }
}

vi.mock("@langchain/langgraph", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as any),
    getCurrentTaskInput: vi.fn(),
  };
});

/**
 * Helper to create a unique temporary directory for each test
 */
function createTempDir(): string {
  return fsSync.mkdtempSync(path.join(os.tmpdir(), "deepagents-composite-"));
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

/**
 * Helper to write a file with automatic parent directory creation
 */
async function writeFile(filePath: string, content: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf-8");
}

/**
 * Helper to create a mock config with state and store
 */
function makeConfig() {
  const state = {
    messages: [],
    files: {},
  };
  const store = new InMemoryStore();

  vi.mocked(getCurrentTaskInput).mockReturnValue(state);

  const runtime = {
    state,
    store,
  };

  const config = {
    store,
    configurable: {},
  };

  return { state, store, runtime, config };
}

describe("CompositeBackend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should delete directories recursively within a route", async () => {
    const { runtime } = makeConfig();
    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/memories/": new StoreBackend(runtime),
    });

    await composite.write("/memories/work/a.txt", "a");
    await composite.write("/memories/work/sub/b.txt", "b");
    await composite.write("/memories/keep.txt", "keep");

    const result = await composite.delete("/memories/work");
    expect(result.error).toBeUndefined();
    expect(result.path).toBe("/memories/work");
    expect((await composite.read("/memories/work/a.txt")).error).toContain(
      "not found",
    );
    expect((await composite.read("/memories/work/sub/b.txt")).error).toContain(
      "not found",
    );
    expect((await composite.read("/memories/keep.txt")).error).toBeUndefined();
  });

  it("should delete a mounted route root", async () => {
    const { runtime } = makeConfig();
    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/memories/": new StoreBackend(runtime),
    });

    await composite.write("/memories/a.txt", "a");
    await composite.write("/memories/sub/b.txt", "b");
    const result = await composite.delete("/memories");

    expect(result).toEqual({ path: "/memories", filesUpdate: null });
    expect((await composite.read("/memories/a.txt")).error).toContain(
      "not found",
    );
    expect((await composite.read("/memories/sub/b.txt")).error).toContain(
      "not found",
    );
  });

  it("should route operations between StateBackend and StoreBackend", async () => {
    const { state, runtime } = makeConfig();

    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/memories/": new StoreBackend(runtime),
    });

    const stateRes = await composite.write("/file.txt", "alpha");
    expect(stateRes.filesUpdate).toBeDefined();
    expect(stateRes.path).toBe("/file.txt");
    Object.assign(state.files, stateRes.filesUpdate!);

    const storeRes = await composite.write("/memories/readme.md", "beta");
    expect(storeRes.error).toBeUndefined();
    expect(storeRes.filesUpdate).toBeNull();

    const lsResult = await composite.ls("/");
    expect(lsResult.error).toBeUndefined();
    const paths = lsResult.files!.map((i) => i.path);
    expect(paths).toContain("/file.txt");
    expect(paths).toContain("/memories/");

    const result1 = await composite.grep("alpha", "/");
    expect(result1.error).toBeUndefined();
    expect(result1.matches!.some((m) => m.path === "/file.txt")).toBe(true);

    const result2 = await composite.grep("beta", "/");
    expect(result2.error).toBeUndefined();
    expect(result2.matches!.some((m) => m.path === "/memories/readme.md")).toBe(
      true,
    );

    const globResult = await composite.glob("**/*.md", "/");
    expect(globResult.error).toBeUndefined();
    expect(
      globResult.files!.some((i) => i.path === "/memories/readme.md"),
    ).toBe(true);
  });

  it("should handle multiple routes", async () => {
    const { state, runtime } = makeConfig();

    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/memories/": new StoreBackend(runtime),
      "/archive/": new StoreBackend(runtime),
      "/cache/": new StoreBackend(runtime),
    });

    const resState = await composite.write("/temp.txt", "ephemeral data");
    expect(resState.filesUpdate).toBeDefined();
    expect(resState.path).toBe("/temp.txt");
    Object.assign(state.files, resState.filesUpdate!);

    const resMem = await composite.write(
      "/memories/important.md",
      "long-term memory",
    );
    expect(resMem.filesUpdate).toBeNull();
    expect(resMem.path).toBe("/important.md");

    const resArchive = await composite.write(
      "/archive/old.log",
      "archived log",
    );
    expect(resArchive.filesUpdate).toBeNull();
    expect(resArchive.path).toBe("/old.log");

    const resCache = await composite.write(
      "/cache/session.json",
      "cached session",
    );
    expect(resCache.filesUpdate).toBeNull();
    expect(resCache.path).toBe("/session.json");

    const lsResult = await composite.ls("/");
    expect(lsResult.error).toBeUndefined();
    const paths = lsResult.files!.map((i) => i.path);
    expect(paths).toContain("/temp.txt");
    expect(paths).toContain("/memories/");
    expect(paths).toContain("/archive/");
    expect(paths).toContain("/cache/");

    const memLsResult = await composite.ls("/memories/");
    expect(memLsResult.error).toBeUndefined();
    const memPaths = memLsResult.files!.map((i) => i.path);
    expect(memPaths).toContain("/memories/important.md");
    expect(memPaths).not.toContain("/temp.txt");
    expect(memPaths).not.toContain("/archive/old.log");

    // grep across all backends with literal text search
    // Note: All written content contains 'e' character
    const grepResult = await composite.grep("e", "/");
    expect(grepResult.error).toBeUndefined();
    const pathsWithContent = grepResult.matches!.map((m) => m.path);
    expect(pathsWithContent).toContain("/temp.txt");
    expect(pathsWithContent).toContain("/memories/important.md");
    expect(pathsWithContent).toContain("/archive/old.log");
    expect(pathsWithContent).toContain("/cache/session.json");

    const globResult = await composite.glob("**/*.md", "/");
    expect(globResult.error).toBeUndefined();
    expect(
      globResult.files!.some((i) => i.path === "/memories/important.md"),
    ).toBe(true);

    const editRes = await composite.edit(
      "/memories/important.md",
      "long-term",
      "persistent",
      false,
    );
    expect(editRes.error).toBeUndefined();
    expect(editRes.occurrences).toBe(1);

    const updatedContent = await composite.read("/memories/important.md");
    expect(updatedContent.content).toContain("persistent memory");
  });

  it("should handle nested directories correctly", async () => {
    const { state, runtime } = makeConfig();

    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/memories/": new StoreBackend(runtime),
      "/archive/": new StoreBackend(runtime),
    });

    const stateFiles: Record<string, string> = {
      "/temp.txt": "temp",
      "/work/file1.txt": "work file 1",
      "/work/projects/proj1.txt": "project 1",
    };

    for (const [path, content] of Object.entries(stateFiles)) {
      const res = await composite.write(path, content);
      if (res.filesUpdate) {
        Object.assign(state.files, res.filesUpdate);
      }
    }

    const memoryFiles: Record<string, string> = {
      "/memories/important.txt": "important",
      "/memories/diary/entry1.txt": "diary entry",
    };

    for (const [path, content] of Object.entries(memoryFiles)) {
      await composite.write(path, content);
    }

    const archiveFiles: Record<string, string> = {
      "/archive/old.txt": "old",
      "/archive/2023/log.txt": "2023 log",
    };

    for (const [path, content] of Object.entries(archiveFiles)) {
      await composite.write(path, content);
    }

    const rootListing = await composite.ls("/");
    expect(rootListing.error).toBeUndefined();
    const rootPaths = rootListing.files!.map((fi) => fi.path);
    expect(rootPaths).toContain("/temp.txt");
    expect(rootPaths).toContain("/work/");
    expect(rootPaths).toContain("/memories/");
    expect(rootPaths).toContain("/archive/");
    expect(rootPaths).not.toContain("/work/file1.txt");
    expect(rootPaths).not.toContain("/memories/important.txt");

    const workListing = await composite.ls("/work/");
    expect(workListing.error).toBeUndefined();
    const workPaths = workListing.files!.map((fi) => fi.path);
    expect(workPaths).toContain("/work/file1.txt");
    expect(workPaths).toContain("/work/projects/");
    expect(workPaths).not.toContain("/work/projects/proj1.txt");

    const memListing = await composite.ls("/memories/");
    expect(memListing.error).toBeUndefined();
    const memPaths = memListing.files!.map((fi) => fi.path);
    expect(memPaths).toContain("/memories/important.txt");
    expect(memPaths).toContain("/memories/diary/");
    expect(memPaths).not.toContain("/memories/diary/entry1.txt");

    const archListing = await composite.ls("/archive/");
    expect(archListing.error).toBeUndefined();
    const archPaths = archListing.files!.map((fi) => fi.path);
    expect(archPaths).toContain("/archive/old.txt");
    expect(archPaths).toContain("/archive/2023/");
    expect(archPaths).not.toContain("/archive/2023/log.txt");
  });

  it("grep should only fan out to routed backends mounted under the search path", async () => {
    const { state, runtime } = makeConfig();

    const memoriesBackend = new StoreBackend(runtime);
    const skillsBackend = new StoreBackend(runtime);
    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/workspace/memories/": memoriesBackend,
      "/skills/": skillsBackend,
    });

    const outsideSpy = vi
      .spyOn(skillsBackend, "grep")
      .mockResolvedValue({ error: "OUTSIDE_ROUTE_CALLED" });
    const insideSpy = vi.spyOn(memoriesBackend, "grep");

    const defaultWrite = await composite.write("/workspace/index.ts", "index");
    expect(defaultWrite.error).toBeUndefined();
    if (defaultWrite.filesUpdate) {
      Object.assign(state.files, defaultWrite.filesUpdate);
    }

    const routedWrite = await composite.write(
      "/workspace/memories/note.md",
      "index memory",
    );
    expect(routedWrite.error).toBeUndefined();

    const result = await composite.grep("index", "/workspace", "**/*");
    expect(result.error).toBeUndefined();

    const paths = new Set((result.matches || []).map((m) => m.path));
    expect(paths).toContain("/workspace/index.ts");
    expect(paths).toContain("/workspace/memories/note.md");
    expect(outsideSpy).not.toHaveBeenCalled();
    expect(insideSpy).toHaveBeenCalledWith(
      "index",
      "/",
      "**/*",
      null,
      undefined,
    );
  });

  it("glob should only fan out to routed backends mounted under the search path", async () => {
    const { state, runtime } = makeConfig();

    const memoriesBackend = new StoreBackend(runtime);
    const skillsBackend = new StoreBackend(runtime);
    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/workspace/memories/": memoriesBackend,
      "/skills/": skillsBackend,
    });

    const outsideSpy = vi.spyOn(skillsBackend, "glob").mockResolvedValue({
      files: [{ path: "/outside.txt" }],
    });
    const insideSpy = vi.spyOn(memoriesBackend, "glob");

    const defaultWrite = await composite.write("/workspace/index.ts", "index");
    expect(defaultWrite.error).toBeUndefined();
    if (defaultWrite.filesUpdate) {
      Object.assign(state.files, defaultWrite.filesUpdate);
    }

    const routedWrite = await composite.write(
      "/workspace/memories/note.md",
      "index memory",
    );
    expect(routedWrite.error).toBeUndefined();

    const result = await composite.glob("**/*", "/workspace");
    expect(result.error).toBeUndefined();

    const paths = new Set((result.files || []).map((f) => f.path));
    expect(paths).toContain("/workspace/index.ts");
    expect(paths).toContain("/workspace/memories/note.md");
    expect(paths).not.toContain("/skills/outside.txt");
    expect(outsideSpy).not.toHaveBeenCalled();
    expect(insideSpy).toHaveBeenCalledWith("**/*", "/");
  });

  it("should return ReadRawResult from readRaw across backends", async () => {
    const { state, runtime } = makeConfig();

    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/store/": new StoreBackend(runtime),
    });

    // Write to both backends
    const stateRes = await composite.write("/file.txt", "state content");
    Object.assign(state.files, stateRes.filesUpdate!);

    await composite.write("/store/file.txt", "store content");

    // readRaw from state backend
    const raw1 = await composite.readRaw("/file.txt");
    expect(raw1.error).toBeUndefined();
    expect(raw1.data).toBeDefined();
    expect(typeof raw1.data!.content).toBe("string");
    expect(raw1.data!.content).toBe("state content");
    expect((raw1.data as any).mimeType).toBe("text/plain");

    // readRaw from store backend
    const raw2 = await composite.readRaw("/store/file.txt");
    expect(raw2.error).toBeUndefined();
    expect(raw2.data).toBeDefined();
    expect(typeof raw2.data!.content).toBe("string");
    expect(raw2.data!.content).toBe("store content");

    // readRaw error for missing file
    const raw3 = await composite.readRaw("/missing.txt");
    expect(raw3.error).toBeDefined();
    expect(raw3.data).toBeUndefined();
  });

  it("should handle trailing slashes in ls", async () => {
    const { state, runtime } = makeConfig();

    const composite = new CompositeBackend(new StateBackend(runtime), {
      "/store/": new StoreBackend(runtime),
    });

    const res = await composite.write("/file.txt", "content");
    Object.assign(state.files, res.filesUpdate!);

    await composite.write("/store/item.txt", "store content");

    const listing = await composite.ls("/");
    expect(listing.error).toBeUndefined();
    const paths = listing.files!.map((fi) => fi.path);
    expect(paths).toEqual(paths.slice().sort());

    const emptyListing1 = await composite.ls("/store/nonexistent/");
    expect(emptyListing1.error).toBeUndefined();
    expect(emptyListing1.files).toEqual([]);

    const emptyListing2 = await composite.ls("/nonexistent/");
    expect(emptyListing2.error).toBeUndefined();
    expect(emptyListing2.files).toEqual([]);

    const listing1 = await composite.ls("/store/");
    expect(listing1.error).toBeUndefined();
    const listing2 = await composite.ls("/store");
    expect(listing2.error).toBeUndefined();
    expect(listing1.files!.map((fi) => fi.path)).toEqual(
      listing2.files!.map((fi) => fi.path),
    );
  });

  it("should handle large tool result interception with default route", async () => {
    const { config } = makeConfig();
    const { createFilesystemMiddleware } = await import("../middleware/fs.js");
    const { ToolMessage } = await import("@langchain/core/messages");
    const { Command } = await import("@langchain/langgraph");

    const middleware = createFilesystemMiddleware({
      backend: (runtime: BackendRuntime) =>
        new CompositeBackend(new StateBackend(runtime), {
          "/memories/": new StoreBackend(runtime),
        }),
      toolTokenLimitBeforeEvict: 1000,
    });

    const largeContent = "z".repeat(5000);
    const toolMessage = new ToolMessage({
      content: largeContent,
      tool_call_id: "test_789",
      name: "test_tool",
    });

    const mockToolFn = async () => toolMessage;
    const mockToolCall = { name: "test_tool", args: {}, id: "test_789" };

    const result = await (middleware as any).wrapToolCall(
      {
        toolCall: mockToolCall,
        config,
        state: { files: {}, messages: [] },
        runtime: {},
      },
      mockToolFn,
    );

    expect(result).toBeInstanceOf(Command);
    expect(result.update.files).toBeDefined();
    expect(
      result.update.files["/large_tool_results/test_789.txt"],
    ).toBeDefined();
    // v2 format: content is a string, not an array
    expect(
      result.update.files["/large_tool_results/test_789.txt"].content,
    ).toEqual(largeContent);

    expect(result.update.messages).toHaveLength(1);
    expect(result.update.messages[0].content).toContain(
      "Tool result too large",
    );
  });

  it("should handle large tool result interception routed to store", async () => {
    const { store } = makeConfig();
    const { createFilesystemMiddleware } = await import("../middleware/fs.js");
    const { ToolMessage } = await import("@langchain/core/messages");

    const middleware = createFilesystemMiddleware({
      backend: (runtime: BackendRuntime) =>
        new CompositeBackend(new StateBackend(runtime), {
          "/large_tool_results/": new StoreBackend(runtime),
        }),
      toolTokenLimitBeforeEvict: 1000,
    });

    const largeContent = "w".repeat(5000);
    const toolMessage = new ToolMessage({
      content: largeContent,
      tool_call_id: "test_routed_123",
      name: "test_tool",
    });

    const mockToolFn = async () => toolMessage;
    const mockToolCall = { name: "test_tool", args: {}, id: "test_routed_123" };

    const result = await (middleware as any).wrapToolCall(
      {
        toolCall: mockToolCall,
        state: { files: {}, messages: [] },
        runtime: { store },
      },
      mockToolFn,
    );

    expect(result).toBeInstanceOf(ToolMessage);
    expect(result.content).toContain("Tool result too large");
    expect(result.content).toContain("/large_tool_results/test_routed_123.txt");

    const storedContent = await store.get(
      ["filesystem"],
      "/test_routed_123.txt",
    );
    expect(storedContent).toBeDefined();
    // v2 format: content is a string, not an array
    expect((storedContent!.value as any).content).toEqual(largeContent);
  });

  it("should work with FilesystemBackend as default and StoreBackend route", async () => {
    const tmpDir = createTempDir();
    try {
      const { runtime } = makeConfig();

      const fsBackend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });
      const storeBackend = new StoreBackend(runtime);
      const composite = new CompositeBackend(fsBackend, {
        "/memories/": storeBackend,
      });

      const r1 = await composite.write("/hello.txt", "hello");
      expect(r1.error).toBeUndefined();
      expect(r1.filesUpdate).toBeNull();

      const r2 = await composite.write("/memories/notes.md", "note");
      expect(r2.error).toBeUndefined();
      expect(r2.filesUpdate).toBeNull(); // Store also returns null

      const infosRoot = await composite.ls("/");
      expect(infosRoot.error).toBeUndefined();
      expect(infosRoot.files!.some((i) => i.path === "/hello.txt")).toBe(true);
      expect(infosRoot.files!.some((i) => i.path === "/memories/")).toBe(true);

      const infosMem = await composite.ls("/memories/");
      expect(infosMem.error).toBeUndefined();
      expect(infosMem.files!.some((i) => i.path === "/memories/notes.md")).toBe(
        true,
      );

      const gm1 = await composite.grep("hello", "/");
      expect(gm1.error).toBeUndefined();
      expect(gm1.matches!.some((m) => m.path === "/hello.txt")).toBe(true);

      const gm2 = await composite.grep("note", "/");
      expect(gm2.error).toBeUndefined();
      expect(gm2.matches!.some((m) => m.path === "/memories/notes.md")).toBe(
        true,
      );

      const gl = await composite.glob("*.md", "/");
      expect(gl.error).toBeUndefined();
      expect(gl.files!.some((i) => i.path === "/memories/notes.md")).toBe(true);
    } finally {
      await removeDir(tmpDir);
    }
  });

  it("should work with StoreBackend as default and another StoreBackend route", async () => {
    const { runtime } = makeConfig();

    const defaultStore = new StoreBackend(runtime);
    const memoriesStore = new StoreBackend(runtime);

    const composite = new CompositeBackend(defaultStore, {
      "/memories/": memoriesStore,
    });

    const res1 = await composite.write("/notes.txt", "default store content");
    expect(res1.error).toBeUndefined();
    expect(res1.path).toBe("/notes.txt");

    const res2 = await composite.write(
      "/memories/important.txt",
      "routed store content",
    );
    expect(res2.error).toBeUndefined();
    expect(res2.path).toBe("/important.txt");

    const content1 = await composite.read("/notes.txt");
    expect(content1.content).toContain("default store content");

    const content2 = await composite.read("/memories/important.txt");
    expect(content2.content).toContain("routed store content");

    const infos = await composite.ls("/");
    expect(infos.error).toBeUndefined();
    const paths = infos.files!.map((i) => i.path);
    expect(paths).toContain("/notes.txt");
    expect(paths).toContain("/memories/");

    const grepResult1 = await composite.grep("default", "/");
    expect(grepResult1.error).toBeUndefined();
    expect(grepResult1.matches!.some((m) => m.path === "/notes.txt")).toBe(
      true,
    );

    const grepResult2 = await composite.grep("routed", "/");
    expect(grepResult2.error).toBeUndefined();
    expect(
      grepResult2.matches!.some((m) => m.path === "/memories/important.txt"),
    ).toBe(true);
  });

  it("should handle nested directories with FilesystemBackend and StoreBackend", async () => {
    const tmpDir = createTempDir();
    try {
      const { runtime } = makeConfig();

      const files: Record<string, string> = {
        [path.join(tmpDir, "local.txt")]: "local file",
        [path.join(tmpDir, "src", "main.py")]: "code",
        [path.join(tmpDir, "src", "utils", "helper.py")]: "utils",
      };

      for (const [filePath, content] of Object.entries(files)) {
        await writeFile(filePath, content);
      }

      const fsBackend = new FilesystemBackend({
        rootDir: tmpDir,
        virtualMode: true,
      });
      const storeBackend = new StoreBackend(runtime);
      const composite = new CompositeBackend(fsBackend, {
        "/memories/": storeBackend,
      });

      await composite.write("/memories/note1.txt", "note 1");
      await composite.write("/memories/deep/note2.txt", "note 2");
      await composite.write("/memories/deep/nested/note3.txt", "note 3");

      const rootListing = await composite.ls("/");
      expect(rootListing.error).toBeUndefined();
      const rootPaths = rootListing.files!.map((fi) => fi.path);
      expect(rootPaths).toContain("/local.txt");
      expect(rootPaths).toContain("/src/");
      expect(rootPaths).toContain("/memories/");
      expect(rootPaths).not.toContain("/src/main.py");
      expect(rootPaths).not.toContain("/memories/note1.txt");

      const srcListing = await composite.ls("/src/");
      expect(srcListing.error).toBeUndefined();
      const srcPaths = srcListing.files!.map((fi) => fi.path);
      expect(srcPaths).toContain("/src/main.py");
      expect(srcPaths).toContain("/src/utils/");
      expect(srcPaths).not.toContain("/src/utils/helper.py");

      const memListing = await composite.ls("/memories/");
      expect(memListing.error).toBeUndefined();
      const memPaths = memListing.files!.map((fi) => fi.path);
      expect(memPaths).toContain("/memories/note1.txt");
      expect(memPaths).toContain("/memories/deep/");
      expect(memPaths).not.toContain("/memories/deep/note2.txt");

      const deepListing = await composite.ls("/memories/deep/");
      expect(deepListing.error).toBeUndefined();
      const deepPaths = deepListing.files!.map((fi) => fi.path);
      expect(deepPaths).toContain("/memories/deep/note2.txt");
      expect(deepPaths).toContain("/memories/deep/nested/");
      expect(deepPaths).not.toContain("/memories/deep/nested/note3.txt");
    } finally {
      await removeDir(tmpDir);
    }
  });

  describe("execute", () => {
    it("should delegate execute to default sandbox backend", async () => {
      const mockSandbox = new MockSandboxBackend();
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(mockSandbox, {
        "/store/": new StoreBackend(runtime),
      });

      const result = await composite.execute("echo hello");
      expect(result.output).toBe("Executed: echo hello");
      expect(result.exitCode).toBe(0);
      expect(mockSandbox.lastCommand).toBe("echo hello");
    });

    it("should throw error when default backend is not sandbox", () => {
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      expect(() => composite.execute("echo hello")).toThrow(
        "doesn't support command execution",
      );
    });

    it("should pass isSandboxBackend check when default backend supports execution", () => {
      const mockSandbox = new MockSandboxBackend();
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(mockSandbox, {
        "/store/": new StoreBackend(runtime),
      });

      expect(isSandboxBackend(composite)).toBe(true);
    });

    it("should delegate id to default sandbox backend", () => {
      const mockSandbox = new MockSandboxBackend();
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(mockSandbox, {
        "/store/": new StoreBackend(runtime),
      });

      expect(composite.id).toBe("mock-sandbox");
    });

    it("should return empty string id when default backend is not sandbox", () => {
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      expect(composite.id).toBe("");
    });
  });

  describe("delete", () => {
    it("should route deletes to the correct backend and restore original paths", async () => {
      const { runtime } = makeConfig();
      const composite = new CompositeBackend(new StoreBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      await composite.write("/local.txt", "local");
      await composite.write("/store/remote.txt", "remote");

      const localDelete = await composite.delete("/local.txt");
      expect(localDelete.error).toBeUndefined();
      expect(localDelete.path).toBe("/local.txt");
      expect((await composite.read("/local.txt")).error).toContain("not found");

      const routedDelete = await composite.delete("/store/remote.txt");
      expect(routedDelete.error).toBeUndefined();
      expect(routedDelete.path).toBe("/store/remote.txt");
      expect((await composite.read("/store/remote.txt")).error).toContain(
        "not found",
      );
    });

    it("should return routed backend errors for missing files", async () => {
      const { runtime } = makeConfig();
      const composite = new CompositeBackend(new StoreBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      const result = await composite.delete("/store/missing.txt");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("not found");
    });

    it("should delete mounted routes beneath a parent path", async () => {
      const defaultConfig = makeConfig();
      const memoriesConfig = makeConfig();
      const skillsConfig = makeConfig();
      const composite = new CompositeBackend(
        new StateBackend(defaultConfig.runtime),
        {
          "/workspace/memories/": new StoreBackend(memoriesConfig.runtime),
          "/skills/": new StoreBackend(skillsConfig.runtime),
        },
      );

      await composite.write("/workspace/memories/note.md", "memory");
      await composite.write("/skills/keep.md", "skill");

      const result = await composite.delete("/workspace");

      expect(result).toEqual({ path: "/workspace", filesUpdate: null });
      expect(
        (await composite.read("/workspace/memories/note.md")).error,
      ).toContain("not found");
      expect((await composite.read("/skills/keep.md")).error).toBeUndefined();
    });

    it("should delete the default backend and all mounted routes at root", async () => {
      const defaultConfig = makeConfig();
      const memoriesConfig = makeConfig();
      const skillsConfig = makeConfig();
      const composite = new CompositeBackend(
        new StateBackend(defaultConfig.runtime),
        {
          "/memories/": new StoreBackend(memoriesConfig.runtime),
          "/skills/": new StoreBackend(skillsConfig.runtime),
        },
      );

      const defaultWrite = await composite.write("/local.txt", "local");
      Object.assign(defaultConfig.state.files, defaultWrite.filesUpdate);
      await composite.write("/memories/note.md", "memory");
      await composite.write("/skills/tool.md", "skill");

      const result = await composite.delete("/");

      expect(result.error).toBeUndefined();
      expect(result.path).toBe("/");
      expect(result.filesUpdate).toEqual({ "/local.txt": null });
      Object.assign(defaultConfig.state.files, result.filesUpdate);
      expect((await composite.read("/local.txt")).error).toContain("not found");
      expect((await composite.read("/memories/note.md")).error).toContain(
        "not found",
      );
      expect((await composite.read("/skills/tool.md")).error).toContain(
        "not found",
      );
    });

    it("should re-prefix filesUpdate keys from routed state backends", async () => {
      const defaultConfig = makeConfig();
      const routeConfig = makeConfig();
      const routedState = new StateBackend(routeConfig.runtime);
      const composite = new CompositeBackend(
        new StoreBackend(defaultConfig.runtime),
        { "/state/": routedState },
      );

      const firstWrite = await routedState.write("/work/a.txt", "a");
      const secondWrite = await routedState.write("/work/b.txt", "b");
      Object.assign(
        routeConfig.state.files,
        firstWrite.filesUpdate,
        secondWrite.filesUpdate,
      );

      const result = await composite.delete("/state/work");

      expect(result).toEqual({
        path: "/state/work",
        filesUpdate: {
          "/state/work/a.txt": null,
          "/state/work/b.txt": null,
        },
      });
    });

    it("should stop sequential fan-out and report possible partial deletion", async () => {
      const defaultConfig = makeConfig();
      const failingConfig = makeConfig();
      const laterConfig = makeConfig();
      const defaultBackend = new StoreBackend(defaultConfig.runtime);
      const failingBackend = new StoreBackend(failingConfig.runtime);
      const laterBackend = new StoreBackend(laterConfig.runtime);
      const failingDelete = vi
        .spyOn(failingBackend, "delete")
        .mockResolvedValue({ error: "injected failure" });
      const laterDelete = vi.spyOn(laterBackend, "delete");
      const composite = new CompositeBackend(defaultBackend, {
        "/failing/": failingBackend,
        "/later/": laterBackend,
      });

      await composite.write("/local.txt", "local");
      await composite.write("/failing/a.txt", "failing");
      await composite.write("/later/b.txt", "later");

      const result = await composite.delete("/");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("injected failure");
      expect(result.error).toContain("may be partial");
      expect(failingDelete).toHaveBeenCalledWith("/");
      expect(laterDelete).not.toHaveBeenCalled();
      expect((await composite.read("/local.txt")).error).toContain("not found");
      expect((await composite.read("/failing/a.txt")).error).toBeUndefined();
      expect((await composite.read("/later/b.txt")).error).toBeUndefined();
    });

    it("should return an error when a routed backend does not support delete", async () => {
      const { runtime } = makeConfig();
      const defaultBackend = new StateBackend(runtime);
      // A backend that omits delete() — capability probing must surface an
      // error rather than throwing.
      const noDeleteBackend = {
        ls: async () => ({ files: [] }),
        read: async () => ({ content: "", mimeType: "text/plain" }),
        write: async () => ({ path: "/x", filesUpdate: null }),
        edit: async () => ({ path: "/x", filesUpdate: null, occurrences: 0 }),
        glob: async () => ({ files: [] }),
        grep: async () => ({ matches: [] }),
      } as unknown as BackendProtocolV2;
      const composite = new CompositeBackend(defaultBackend, {
        "/nodelete/": noDeleteBackend,
      });

      const result = await composite.delete("/nodelete/x.txt");

      expect(result.path).toBeUndefined();
      expect(result.error).toContain("deletion is not");
    });
  });

  describe("uploadFiles", () => {
    it("should route uploads to correct backend based on path", async () => {
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      const files: Array<[string, Uint8Array]> = [
        ["/local.txt", new TextEncoder().encode("local content")],
        ["/store/remote.txt", new TextEncoder().encode("remote content")],
      ];

      const result = await composite.uploadFiles(files);
      expect(result).toHaveLength(2);
      expect(result[0].path).toBe("/local.txt");
      expect(result[0].error).toBeNull();
      expect(result[1].path).toBe("/store/remote.txt");
      expect(result[1].error).toBeNull();
    });

    it("should batch uploads by backend", async () => {
      const { runtime } = makeConfig();

      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      const files: Array<[string, Uint8Array]> = [
        ["/a.txt", new TextEncoder().encode("a")],
        ["/store/b.txt", new TextEncoder().encode("b")],
        ["/c.txt", new TextEncoder().encode("c")],
        ["/store/d.txt", new TextEncoder().encode("d")],
      ];

      const result = await composite.uploadFiles(files);
      expect(result).toHaveLength(4);

      // Check all succeeded
      for (const r of result) {
        expect(r.error).toBeNull();
      }

      // Check original paths preserved
      expect(result[0].path).toBe("/a.txt");
      expect(result[1].path).toBe("/store/b.txt");
      expect(result[2].path).toBe("/c.txt");
      expect(result[3].path).toBe("/store/d.txt");
    });
  });

  describe("downloadFiles", () => {
    it("should route downloads to correct backend based on path", async () => {
      const { state, runtime } = makeConfig();

      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      // Write to both backends
      const writeRes = await composite.write("/local.txt", "local content");
      if (writeRes.filesUpdate) {
        Object.assign(state.files, writeRes.filesUpdate);
      }
      await composite.write("/store/remote.txt", "remote content");

      const result = await composite.downloadFiles([
        "/local.txt",
        "/store/remote.txt",
      ]);
      expect(result).toHaveLength(2);

      expect(result[0].path).toBe("/local.txt");
      expect(result[0].error).toBeNull();
      expect(new TextDecoder().decode(result[0].content!)).toBe(
        "local content",
      );

      expect(result[1].path).toBe("/store/remote.txt");
      expect(result[1].error).toBeNull();
      expect(new TextDecoder().decode(result[1].content!)).toBe(
        "remote content",
      );
    });

    it("should handle mixed results across backends", async () => {
      const { state, runtime } = makeConfig();

      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/store/": new StoreBackend(runtime),
      });

      // Only write to state backend
      const writeRes = await composite.write("/exists.txt", "I exist");
      if (writeRes.filesUpdate) {
        Object.assign(state.files, writeRes.filesUpdate);
      }

      const result = await composite.downloadFiles([
        "/exists.txt",
        "/missing.txt",
        "/store/missing.txt",
      ]);
      expect(result).toHaveLength(3);

      expect(result[0].error).toBeNull();
      expect(result[1].error).toBe("file_not_found");
      expect(result[2].error).toBe("file_not_found");
    });
  });

  describe("large result sets", () => {
    /**
     * Backend stub returning a large fixed result set, used to exercise the
     * composite merge paths without a real filesystem walk.
     */
    function makeLargeBackend(fileCount: number, matchCount: number) {
      const files = Array.from({ length: fileCount }, (_, i) => ({
        path: `/f${i}.txt`,
        is_dir: false,
      }));
      const matches = Array.from({ length: matchCount }, (_, i) => ({
        path: `/f${i}.txt`,
        line: 1,
        text: "hit",
      }));
      return {
        ls: vi.fn().mockResolvedValue({ files }),
        read: vi.fn().mockResolvedValue({ content: "" }),
        readRaw: vi.fn().mockResolvedValue({ data: {} }),
        write: vi.fn().mockResolvedValue({ path: "" }),
        edit: vi.fn().mockResolvedValue({ path: "" }),
        grep: vi.fn().mockResolvedValue({ matches }),
        glob: vi.fn().mockResolvedValue({ files }),
      };
    }

    it("glob does not overflow the call stack on a huge default-backend result", async () => {
      // 200k entries comfortably exceeds V8's argument-spread limit
      // (~65k-125k), which `results.push(...files)` would hit.
      const composite = new CompositeBackend(makeLargeBackend(200_000, 0), {});

      const result = await composite.glob("**/*", "/");

      expect(result.error).toBeUndefined();
      expect(result.files).toHaveLength(200_000);
    });

    it("grep does not overflow the call stack on a huge default-backend result", async () => {
      const composite = new CompositeBackend(makeLargeBackend(0, 200_000), {});

      const result = await composite.grep("hit", "/");

      expect(result.error).toBeUndefined();
      expect(result.matches).toHaveLength(200_000);
    });

    it("glob does not overflow when merging a huge routed-backend result", async () => {
      const composite = new CompositeBackend(makeLargeBackend(0, 0), {
        "/big/": makeLargeBackend(200_000, 0),
      });

      const result = await composite.glob("**/*", "/");

      expect(result.error).toBeUndefined();
      expect(result.files).toHaveLength(200_000);
    });
  });

  describe("grep maxCount", () => {
    function makeGrepBackend(matches: GrepResult["matches"]) {
      return {
        ls: vi.fn().mockResolvedValue({ files: [] }),
        read: vi.fn().mockResolvedValue({ content: "" }),
        readRaw: vi.fn().mockResolvedValue({ data: {} }),
        write: vi.fn().mockResolvedValue({ path: "" }),
        edit: vi.fn().mockResolvedValue({ path: "" }),
        grep: vi.fn().mockResolvedValue({ matches }),
        glob: vi.fn().mockResolvedValue({ files: [] }),
      };
    }

    it("caps matches and flags truncated when the default backend exceeds maxCount", async () => {
      const matches = Array.from({ length: 10 }, (_, i) => ({
        path: `/f${i}.txt`,
        line: 1,
        text: "hit",
      }));
      const composite = new CompositeBackend(makeGrepBackend(matches), {});

      const result = await composite.grep("hit", "/", null, 5);

      expect(result.matches).toHaveLength(5);
      expect(result.truncated).toBe(true);
    });

    it("splits the maxCount budget across default and routed backends", async () => {
      const defaultMatches = Array.from({ length: 4 }, (_, i) => ({
        path: `/d${i}.txt`,
        line: 1,
        text: "hit",
      }));
      const routedMatches = Array.from({ length: 4 }, (_, i) => ({
        path: `/r${i}.txt`,
        line: 1,
        text: "hit",
      }));
      const defaultBackend = makeGrepBackend(defaultMatches);
      const routedBackend = makeGrepBackend(routedMatches);
      const composite = new CompositeBackend(defaultBackend, {
        "/memories/": routedBackend,
      });

      const result = await composite.grep("hit", "/", null, 5);

      // Default fills 4 of the 5 budget; the route gets the remaining 1.
      expect(defaultBackend.grep).toHaveBeenCalledWith(
        "hit",
        "/",
        null,
        5,
        undefined,
      );
      expect(routedBackend.grep).toHaveBeenCalledWith(
        "hit",
        "/",
        null,
        1,
        undefined,
      );
      expect(result.matches).toHaveLength(5);
      expect(result.truncated).toBe(true);
      expect(result.matches!.some((m) => m.path === "/memories/r0.txt")).toBe(
        true,
      );
    });

    it("forwards ignoreCase only to backends that support it", async () => {
      const defaultBackend = makeGrepBackend([]);
      const routedBackend = {
        ...makeGrepBackend([]),
        supportsGrepIgnoreCase: true,
      };
      const composite = new CompositeBackend(defaultBackend, {
        "/memories/": routedBackend,
      });

      await composite.grep("hit", "/", null, null, { ignoreCase: true });

      expect(composite.supportsGrepIgnoreCase).toBe(true);
      expect(defaultBackend.grep).toHaveBeenCalledWith(
        "hit",
        "/",
        null,
        null,
        undefined,
      );
      expect(routedBackend.grep).toHaveBeenCalledWith("hit", "/", null, null, {
        ignoreCase: true,
      });
    });

    it("short-circuits remaining routes once the budget is exhausted", async () => {
      const defaultMatches = Array.from({ length: 5 }, (_, i) => ({
        path: `/d${i}.txt`,
        line: 1,
        text: "hit",
      }));
      const defaultBackend = makeGrepBackend(defaultMatches);
      const routedBackend = makeGrepBackend([
        { path: "/r0.txt", line: 1, text: "hit" },
      ]);
      const composite = new CompositeBackend(defaultBackend, {
        "/memories/": routedBackend,
      });

      const result = await composite.grep("hit", "/", null, 5);

      expect(routedBackend.grep).not.toHaveBeenCalled();
      expect(result.matches).toHaveLength(5);
      expect(result.truncated).toBe(true);
    });

    it("returns all matches untruncated when under the cap", async () => {
      const matches = [
        { path: "/a.txt", line: 1, text: "hit" },
        { path: "/b.txt", line: 2, text: "hit" },
      ];
      const composite = new CompositeBackend(makeGrepBackend(matches), {});

      const result = await composite.grep("hit", "/", null, 1000);

      expect(result.matches).toHaveLength(2);
      expect(result.truncated).toBe(false);
    });
  });

  describe("route prefix matching", () => {
    it("should not route a sibling path that only shares a string prefix with a route", async () => {
      const { state, runtime } = makeConfig();
      const store = new StoreBackend(runtime);
      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/foo": store,
      });

      // "/foobar.txt" is not under "/foo", so it belongs to the default backend
      const res = await composite.write("/foobar.txt", "sibling");
      expect(res.error).toBeUndefined();
      expect(res.filesUpdate).toBeDefined();
      expect(res.filesUpdate).not.toBeNull();
      expect(Object.keys(res.filesUpdate!)).toEqual(["/foobar.txt"]);
      Object.assign(state.files, res.filesUpdate!);

      // The "/foo" backend must not have received a mangled "/bar.txt" key
      expect((await store.read("/bar.txt")).error).toContain("not found");
      expect((await composite.read("/foobar.txt")).content).toContain(
        "sibling",
      );
    });

    it.each(["read", "readRaw", "write", "edit", "delete"] as const)(
      "%s should send a sibling path to the default backend, not the prefix route",
      async (op) => {
        const { runtime } = makeConfig();
        const defaultBackend = new StateBackend(runtime);
        const routed = new StoreBackend(runtime);
        const defaultSpy = vi.spyOn(defaultBackend, op);
        const routedSpy = vi.spyOn(routed, op);
        const composite = new CompositeBackend(defaultBackend, {
          "/foo": routed,
        });

        const callers = {
          read: () => composite.read("/foobar.txt"),
          readRaw: () => composite.readRaw("/foobar.txt"),
          write: () => composite.write("/foobar.txt", "x"),
          edit: () => composite.edit("/foobar.txt", "a", "b"),
          delete: () => composite.delete("/foobar.txt"),
        };
        await callers[op]();

        expect(routedSpy).not.toHaveBeenCalled();
        expect(defaultSpy).toHaveBeenCalledOnce();
        expect(defaultSpy.mock.calls[0][0]).toBe("/foobar.txt");
      },
    );

    it("should resolve the exact route root to '/' on the routed backend", async () => {
      const { runtime } = makeConfig();
      const routed = new StoreBackend(runtime);
      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/foo": routed,
      });

      const [, key] = composite.resolveBackendForPath("/foo");
      expect(key).toBe("/");

      await composite.write("/foo/a.txt", "a");
      const result = await composite.delete("/foo");
      expect(result.error).toBeUndefined();
      expect((await routed.read("/a.txt")).error).toContain("not found");
    });

    it("should route paths under a route registered without a trailing slash", async () => {
      const { runtime } = makeConfig();
      const store = new StoreBackend(runtime);
      const composite = new CompositeBackend(new StateBackend(runtime), {
        "/foo": store,
      });

      const res = await composite.write("/foo/notes.txt", "routed");
      expect(res.error).toBeUndefined();
      expect(res.filesUpdate).toBeNull();
      expect((await store.read("/notes.txt")).content).toContain("routed");
    });
  });
});

describe.skipIf(process.platform === "win32")(
  "CompositeBackend realpath hook",
  () => {
    let root: string;

    beforeEach(async () => {
      root = fsSync.mkdtempSync(
        path.join(os.tmpdir(), "deepagents-comp-real-"),
      );
      await fs.mkdir(path.join(root, "secret"));
      await fs.symlink("secret", path.join(root, "link"));
    });

    afterEach(async () => {
      await fs.rm(root, { recursive: true, force: true });
    });

    it("resolves through a routed backend and re-adds the route prefix", async () => {
      const composite = new CompositeBackend(new StateBackend(), {
        "/disk/": new FilesystemBackend({ rootDir: root, virtualMode: true }),
      });
      expect(await realpathOf(composite)("/disk/link/key")).toBe(
        "/disk/secret/key",
      );
      expect(await realpathOf(composite)("/disk")).toBe("/disk/");
    });

    it("resolves through the default backend", async () => {
      const composite = new CompositeBackend(
        new FilesystemBackend({ rootDir: root, virtualMode: true }),
        { "/mem/": new StateBackend() },
      );
      expect(await realpathOf(composite)("/link/key")).toBe("/secret/key");
    });

    it("returns the path unchanged when the owning backend has no realpath hook", async () => {
      const composite = new CompositeBackend(new StateBackend(), {
        "/disk/": new FilesystemBackend({ rootDir: root, virtualMode: true }),
      });
      expect(await realpathOf(composite)("/other/./x")).toBe("/other/./x");
    });
  },
);

describe("CompositeBackend.ls with nested mounts", () => {
  const makeNested = () => {
    const store = new InMemoryStore();
    return new CompositeBackend(
      new StoreBackend({ store, namespace: ["listing-default"] }),
      {
        "/workspace/memories/": new StoreBackend({
          store,
          namespace: ["listing-mounted"],
        }),
      },
    );
  };
  const paths = (result: LsResult) => result.files!.map((fi) => fi.path).sort();

  it("lists a nested mount as a directory of its parent", async () => {
    const backend = makeNested();
    await backend.write("/workspace/local.txt", "local");
    await backend.write("/workspace/memories/note.txt", "mounted");

    const result = await backend.ls("/workspace");

    expect(result.error).toBeUndefined();
    expect(paths(result)).toEqual([
      "/workspace/local.txt",
      "/workspace/memories/",
    ]);
    expect(
      result.files!.find((fi) => fi.path === "/workspace/memories/")?.is_dir,
    ).toBe(true);
  });

  it("lists only the first segment of a nested mount at the root", async () => {
    const backend = makeNested();
    await backend.write("/workspace/local.txt", "local");
    await backend.write("/workspace/memories/note.txt", "mounted");

    const result = await backend.ls("/");

    expect(paths(result)).toEqual(["/workspace/"]);
  });

  it("lists a mount that exists only as a path prefix when nothing else is there", async () => {
    const backend = makeNested();
    await backend.write("/workspace/memories/note.txt", "mounted");

    expect(paths(await backend.ls("/workspace/"))).toEqual([
      "/workspace/memories/",
    ]);
  });

  it("still lists the contents of the mount itself", async () => {
    const backend = makeNested();
    await backend.write("/workspace/memories/note.txt", "mounted");

    expect(paths(await backend.ls("/workspace/memories"))).toEqual([
      "/workspace/memories/note.txt",
    ]);
  });

  it("does not duplicate a directory the default backend already reports", async () => {
    const backend = makeNested();
    // Lives in the default backend under the same directory name.
    await backend.write("/workspace/memories-old/a.txt", "x");
    await backend.write("/workspace/memories/note.txt", "mounted");

    const root = paths(await backend.ls("/"));
    const workspace = paths(await backend.ls("/workspace"));

    expect(root).toEqual(["/workspace/"]);
    expect(workspace).toEqual([
      "/workspace/memories-old/",
      "/workspace/memories/",
    ]);
  });

  it("lists a mount nested inside another mount", async () => {
    const store = new InMemoryStore();
    const backend = new CompositeBackend(
      new StoreBackend({ store, namespace: ["default"] }),
      {
        "/a/": new StoreBackend({ store, namespace: ["a"] }),
        "/a/b/": new StoreBackend({ store, namespace: ["b"] }),
      },
    );
    await backend.write("/a/file.txt", "x");

    expect(paths(await backend.ls("/a"))).toEqual(["/a/b/", "/a/file.txt"]);
  });

  it("returns the default backend's error instead of hiding it", async () => {
    const failing = {
      ls: async () => ({ error: "backend unavailable" }),
    } as unknown as BackendProtocolV2;
    const backend = new CompositeBackend(failing, {
      "/workspace/memories/": new StoreBackend({
        store: new InMemoryStore(),
        namespace: ["m"],
      }),
    });

    expect((await backend.ls("/workspace")).error).toBe("backend unavailable");
    expect((await backend.ls("/")).error).toBe("backend unavailable");
  });
});
