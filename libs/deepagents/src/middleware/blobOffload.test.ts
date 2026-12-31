import { describe, it, expect, vi } from "vitest";
import { Command } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import { AIMessage, HumanMessage, ToolMessage } from "langchain";
import { createHash } from "node:crypto";

import {
  BLOB_REF_KEY,
  BlobCache,
  hydrateMessages,
  offloadHumanMessages,
  offloadMessages,
  offloadToolResult,
} from "./blobOffload.js";
import type {
  AnyBackendProtocol,
  FileDownloadResponse,
  FileUploadResponse,
} from "../backends/protocol.js";

const PNG_BASE64 = Buffer.from("not a real png, just some bytes").toString(
  "base64",
);
const PNG_DIGEST = createHash("sha256")
  .update(Buffer.from(PNG_BASE64, "base64"))
  .digest("hex");

const toolResult = (block: Record<string, unknown>, toolCallId = "call_1") =>
  new ToolMessage({
    tool_call_id: toolCallId,
    name: "read_file",
    content: [block as never],
  });

function fakeBackend(
  overrides: Partial<AnyBackendProtocol> = {},
): AnyBackendProtocol {
  return {
    async uploadFiles(files): Promise<FileUploadResponse[]> {
      return files.map(([path]) => ({ path, error: null }));
    },
    async downloadFiles(paths): Promise<FileDownloadResponse[]> {
      return paths.map((path) => ({
        path,
        content: null,
        error: "file_not_found",
      }));
    },
    ...overrides,
  } as AnyBackendProtocol;
}

describe("BlobCache", () => {
  it("returns undefined for an unknown digest", () => {
    expect(new BlobCache().get("nope")).toBeUndefined();
  });

  it("round-trips a stored payload", () => {
    const cache = new BlobCache();
    cache.set("abc", "payload");
    expect(cache.get("abc")).toBe("payload");
  });

  it("evicts least-recently-used entries once the size bound is exceeded", () => {
    const cache = new BlobCache(10);
    cache.set("a", "12345");
    cache.set("b", "12345");
    // "a" is now oldest; this set pushes total size over the bound and should evict it.
    cache.set("c", "12345");
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe("12345");
    expect(cache.get("c")).toBe("12345");
  });

  it("does not evict entries a get just marked as most-recently-used", () => {
    const cache = new BlobCache(10);
    cache.set("a", "12345");
    cache.set("b", "12345");
    cache.get("a"); // "a" is now most-recently-used; "b" is oldest.
    cache.set("c", "12345");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("12345");
    expect(cache.get("c")).toBe("12345");
  });
});

describe("offloadMessages", () => {
  it("replaces an inline base64 block with a blob reference", async () => {
    const backend = fakeBackend();
    const cache = new Map();
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
    });

    const [result] = await offloadMessages([message], backend, "/blobs", cache);

    expect((result as ToolMessage).content).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);
  });

  it("keeps a block's other metadata through offload and hydration", async () => {
    const backend = fakeBackend();
    const cache = new Map();
    const block = {
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
      metadata: { name: "screenshot.png" },
    };

    const [stubbed] = await offloadMessages(
      [toolResult(block)],
      backend,
      "/blobs",
      cache,
    );
    const [hydrated] = await hydrateMessages(
      [stubbed],
      backend,
      "/blobs",
      cache,
    );

    expect((stubbed as ToolMessage).content).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        metadata: { name: "screenshot.png", [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);
    expect((hydrated as ToolMessage).content).toEqual([block]);
  });

  it("rehydrates raw image URLs from storage without losing the OpenAI detail setting", async () => {
    const uploadFiles = vi.fn(async (files: Array<[string, Uint8Array]>) =>
      files.map(([path]) => ({ path, error: null })),
    );
    const downloadFiles = vi.fn(async (paths: string[]) =>
      paths.map((path) => ({
        path,
        content: Buffer.from(PNG_BASE64, "base64"),
        error: null,
      })),
    );
    const backend = fakeBackend({ uploadFiles, downloadFiles });
    const prefix = "data:image/png;base64,";
    const url = prefix + PNG_BASE64;
    const block = {
      type: "image_url",
      image_url: { url, detail: "low" },
    } as const;
    const message = new HumanMessage({
      content: [
        block,
        { type: "image_url", image_url: { url, detail: "high" } },
      ],
    });

    const [stub] = await offloadMessages(
      [message],
      backend,
      "/blobs",
      new Map(),
    );

    expect(uploadFiles.mock.calls[0][0].map(([path]) => path)).toEqual([
      `/blobs/${PNG_DIGEST}`,
    ]);
    expect((stub as HumanMessage).content).toEqual([
      {
        type: "image_url",
        image_url: { url: prefix, detail: "low" },
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
      {
        type: "image_url",
        image_url: { url: prefix, detail: "high" },
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);

    const [restored] = await hydrateMessages(
      [stub],
      backend,
      "/blobs",
      new Map(),
    );
    expect(downloadFiles).toHaveBeenCalledWith([`/blobs/${PNG_DIGEST}`]);
    expect((restored as HumanMessage).content).toEqual(message.content);

    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 0,
        model: "gpt-4o",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "OK" },
            finish_reason: "stop",
          },
        ],
      }),
    );
    const model = new ChatOpenAI({
      model: "gpt-4o",
      apiKey: "test-key",
      maxRetries: 0,
      useResponsesApi: false,
      configuration: { fetch },
    });
    await model.invoke([restored as HumanMessage]);
    const request = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(request.messages[0].content).toEqual(message.content);
  });

  it("leaves remote and malformed image URLs alone", async () => {
    const backend = fakeBackend({ uploadFiles: vi.fn() });
    const message = new HumanMessage({
      content: [
        { type: "image_url", image_url: "https://example.com/image.png" },
        { type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
      ],
    });

    const [result] = await offloadMessages(
      [message],
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toBe(message);
    expect(backend.uploadFiles).not.toHaveBeenCalled();
  });

  it("uploads identical content only once", async () => {
    const uploadFiles = vi.fn(async (files: Array<[string, Uint8Array]>) =>
      files.map(([path]) => ({ path, error: null })),
    );
    const backend = fakeBackend({ uploadFiles });
    const cache = new Map();
    const messages = [
      toolResult(
        { type: "image", mimeType: "image/png", data: PNG_BASE64 },
        "call_1",
      ),
      toolResult(
        { type: "image", mimeType: "image/png", data: PNG_BASE64 },
        "call_2",
      ),
    ];

    await offloadMessages(messages, backend, "/blobs", cache);

    expect(uploadFiles).toHaveBeenCalledTimes(1);
    expect(uploadFiles.mock.calls[0]?.[0]).toHaveLength(1);
  });

  it("keeps content inline when the upload fails", async () => {
    const backend = fakeBackend({
      uploadFiles: vi.fn(async () => {
        throw new Error("network error");
      }),
    });
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
    });

    const [result] = await offloadMessages(
      [message],
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toBe(message);
  });

  it("leaves messages untouched when the backend has no uploadFiles", async () => {
    const backend = fakeBackend({ uploadFiles: undefined });
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
    });

    const [result] = await offloadMessages(
      [message],
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toBe(message);
  });

  it("does not modify the original message", async () => {
    const backend = fakeBackend();
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
    });

    const [result] = await offloadMessages(
      [message],
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).not.toBe(message);
    expect(message.content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
    ]);
  });

  it("offloads a non-ToolMessage the same way as a ToolMessage", async () => {
    const backend = fakeBackend();
    const message = new HumanMessage({
      content: [
        { type: "image", mimeType: "image/png", data: PNG_BASE64 } as never,
      ],
    });

    const [result] = await offloadMessages(
      [message],
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toBeInstanceOf(HumanMessage);
    expect((result as HumanMessage).content).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);
  });
});

describe("offloadToolResult", () => {
  it("preserves ToolMessage identity fields", async () => {
    const backend = fakeBackend();
    const message = toolResult(
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
      "call_42",
    );

    const result = (await offloadToolResult(
      message,
      backend,
      "/blobs",
      new Map(),
    )) as ToolMessage;

    expect(result.tool_call_id).toBe("call_42");
    expect(result.name).toBe("read_file");
  });

  it("offloads messages inside a Command update", async () => {
    const backend = fakeBackend();
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
    });
    const command = { update: { messages: [message], files: { foo: "bar" } } };

    const result = (await offloadToolResult(
      command,
      backend,
      "/blobs",
      new Map(),
    )) as typeof command;

    expect((result.update.messages[0] as ToolMessage).content).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);
    expect(result.update.files).toEqual({ foo: "bar" });
  });

  it("preserves Command class identity when offloading its update", async () => {
    const backend = fakeBackend();
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      data: PNG_BASE64,
    });
    const command = new Command({
      update: { messages: [message], files: { foo: "bar" } },
    });

    const result = await offloadToolResult(
      command,
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toBeInstanceOf(Command);
    expect((result as Command)._updateAsTuples()).toEqual([
      [
        "messages",
        [expect.objectContaining({ tool_call_id: message.tool_call_id })],
      ],
      ["files", { foo: "bar" }],
    ]);
  });

  it("preserves ToolMessage metadata", async () => {
    const backend = fakeBackend();
    const message = new ToolMessage({
      tool_call_id: "call_42",
      name: "read_file",
      content: [
        { type: "image", mimeType: "image/png", data: PNG_BASE64 } as never,
      ],
      metadata: { channel: "artifacts" },
    });

    const result = (await offloadToolResult(
      message,
      backend,
      "/blobs",
      new Map(),
    )) as ToolMessage;

    expect(result.metadata).toEqual({ channel: "artifacts" });
  });
});

describe("offloadHumanMessages", () => {
  const humanWithImage = (id: string) =>
    new HumanMessage({
      id,
      content: [
        { type: "image", mimeType: "image/png", data: PNG_BASE64 } as never,
      ],
    });

  it("offloads a HumanMessage added since the last AIMessage", async () => {
    const backend = fakeBackend();
    const stateMessages = [
      new AIMessage({ content: "hi" }),
      humanWithImage("h1"),
    ];

    const result = await offloadHumanMessages(
      { stateMessages, pending: [] },
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toHaveLength(1);
    expect((result[0] as HumanMessage).content).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);
  });

  it("ignores a HumanMessage at or before the last AIMessage", async () => {
    const backend = fakeBackend();
    const stateMessages = [
      humanWithImage("h1"),
      new AIMessage({ content: "hi" }),
    ];

    const result = await offloadHumanMessages(
      { stateMessages, pending: [] },
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toEqual([]);
  });

  it("prefers a version already queued in pending over the state copy", async () => {
    const backend = fakeBackend();
    const stateMessages = [
      new AIMessage({ content: "hi" }),
      humanWithImage("h1"),
    ];
    const alreadyStubbed = new HumanMessage({
      id: "h1",
      content: [{ type: "text", text: "already offloaded" } as never],
    });

    const result = await offloadHumanMessages(
      { stateMessages, pending: [alreadyStubbed] },
      backend,
      "/blobs",
      new Map(),
    );

    // The already-stubbed version has no inline data, so there's nothing left to offload.
    expect(result).toEqual([alreadyStubbed]);
  });

  it("returns pending unchanged when there are no candidates", async () => {
    const backend = fakeBackend();
    const pending = [toolResult({ type: "text", text: "unrelated" })];

    const result = await offloadHumanMessages(
      { stateMessages: [new AIMessage({ content: "hi" })], pending },
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).toEqual(pending);
  });

  it("does not modify the original HumanMessage", async () => {
    const backend = fakeBackend();
    const message = humanWithImage("h1");

    await offloadHumanMessages(
      {
        stateMessages: [new AIMessage({ content: "hi" }), message],
        pending: [],
      },
      backend,
      "/blobs",
      new Map(),
    );

    expect(message.content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
    ]);
  });
});

describe("hydrateMessages", () => {
  const referenceMessage = () =>
    toolResult({
      type: "image",
      mimeType: "image/png",
      metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
    });

  it("resolves a reference from the cache without calling the backend", async () => {
    const downloadFiles = vi.fn();
    const backend = fakeBackend({ downloadFiles });
    const cache = new Map();
    cache.set(PNG_DIGEST, PNG_BASE64);

    const [result] = await hydrateMessages(
      [referenceMessage()],
      backend,
      "/blobs",
      cache,
    );

    expect((result as ToolMessage).content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
    ]);
    expect(downloadFiles).not.toHaveBeenCalled();
  });

  it("resolves a top-level reference written by earlier versions", async () => {
    const cache = new Map();
    cache.set(PNG_DIGEST, PNG_BASE64);
    const legacy = toolResult({
      type: "image",
      mimeType: "image/png",
      [BLOB_REF_KEY]: PNG_DIGEST,
    });

    const [result] = await hydrateMessages(
      [legacy],
      fakeBackend(),
      "/blobs",
      cache,
    );

    expect((result as ToolMessage).content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
    ]);
  });

  it("falls back to the backend on a cache miss, then caches the result", async () => {
    const raw = Buffer.from(PNG_BASE64, "base64");
    const downloadFiles = vi.fn(async (paths: string[]) =>
      paths.map((path) => ({ path, content: raw, error: null })),
    );
    const backend = fakeBackend({ downloadFiles });
    const cache = new Map();

    const [first] = await hydrateMessages(
      [referenceMessage()],
      backend,
      "/blobs",
      cache,
    );
    expect((first as ToolMessage).content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
    ]);
    expect(downloadFiles).toHaveBeenCalledTimes(1);

    await hydrateMessages([referenceMessage()], backend, "/blobs", cache);
    expect(downloadFiles).toHaveBeenCalledTimes(1);
  });

  it("treats content that fails the integrity check as missing", async () => {
    const wrongBytes = Buffer.from("this is not the right content");
    const backend = fakeBackend({
      downloadFiles: async (paths) =>
        paths.map((path) => ({ path, content: wrongBytes, error: null })),
    });

    const [result] = await hydrateMessages(
      [referenceMessage()],
      backend,
      "/blobs",
      new Map(),
    );

    expect((result as ToolMessage).content).toEqual([
      { type: "text", text: expect.stringContaining("no longer available") },
    ]);
  });

  it("degrades to a placeholder when the blob is missing", async () => {
    const backend = fakeBackend();

    const [result] = await hydrateMessages(
      [referenceMessage()],
      backend,
      "/blobs",
      new Map(),
    );

    expect((result as ToolMessage).content).toEqual([
      { type: "text", text: expect.stringContaining("no longer available") },
    ]);
  });

  it("degrades to a placeholder instead of throwing on a malformed reference", async () => {
    const backend = fakeBackend();
    const message = toolResult({
      type: "image",
      mimeType: "image/png",
      metadata: { [BLOB_REF_KEY]: [] },
    });

    const run = async () =>
      hydrateMessages([message], backend, "/blobs", new Map());

    await expect(run()).resolves.not.toThrow();
    const [result] = await run();
    expect((result as ToolMessage).content).toEqual([
      { type: "text", text: expect.stringContaining("no longer available") },
    ]);
  });

  it("does not modify the original message", async () => {
    const backend = fakeBackend();
    const cache = new Map();
    cache.set(PNG_DIGEST, PNG_BASE64);
    const message = referenceMessage();

    const [result] = await hydrateMessages([message], backend, "/blobs", cache);

    expect(result).not.toBe(message);
    expect(message.content).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
      },
    ]);
  });

  it("returns the same array when nothing references a blob", async () => {
    const backend = fakeBackend();
    const messages = [toolResult({ type: "text", text: "hello" })];

    const result = await hydrateMessages(
      messages,
      backend,
      "/blobs",
      new Map(),
    );

    expect(result).not.toBe(messages);
    expect(result[0]).toBe(messages[0]);
  });

  it("hydrates a reference on a non-ToolMessage instead of dropping it", async () => {
    const backend = fakeBackend();
    const cache = new Map();
    cache.set(PNG_DIGEST, PNG_BASE64);
    const message = new HumanMessage({
      content: [
        {
          type: "image",
          mimeType: "image/png",
          metadata: { [BLOB_REF_KEY]: PNG_DIGEST },
        } as never,
      ],
    });

    const [result] = await hydrateMessages([message], backend, "/blobs", cache);

    expect(result).toBeInstanceOf(HumanMessage);
    expect((result as HumanMessage).content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG_BASE64 },
    ]);
  });
});
