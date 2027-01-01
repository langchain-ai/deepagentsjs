import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  HumanMessage,
  AIMessage,
  ToolMessage,
  getNotificationMetadata,
} from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { isCommand, MemorySaver } from "@langchain/langgraph";
import { ContextOverflowError } from "@langchain/core/errors";
import { createAgent, providerStrategy, tool, toolStrategy } from "langchain";
import { z } from "zod/v4";
import { createDeepAgent } from "../agent.js";
import {
  createSummarizationMiddleware,
  type SummarizationEvent,
} from "./summarization.js";
import type {
  BackendProtocol,
  FileDownloadResponse,
  WriteResult,
} from "../backends/protocol.js";
import { createMockBackend } from "./test.js";

const mockCountTokensApproximately = vi.hoisted(() => vi.fn());

vi.mock("langchain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("langchain")>();
  mockCountTokensApproximately.mockImplementation(
    actual.countTokensApproximately,
  );

  return {
    ...actual,
    countTokensApproximately: mockCountTokensApproximately,
  };
});

// Mock the initChatModel function from langchain/chat_models/universal
vi.mock("langchain/chat_models/universal", () => {
  return {
    initChatModel: async (_modelName: string) => {
      return {
        async invoke(_messages: any) {
          return {
            content: "This is a summary of the conversation.",
          };
        },
        // Mock profile with maxInputTokens for testing
        profile: {
          maxInputTokens: 128000,
        },
      };
    },
  };
});

/**
 * Helper to call wrapModelCall and capture what was passed to the handler.
 *
 * Returns { result, capturedRequest } where:
 * - result: the return value from wrapModelCall (AIMessage or Command)
 * - capturedRequest: the request passed to the handler (or null if handler wasn't called)
 */
async function callWrapModelCall(
  middleware: ReturnType<typeof createSummarizationMiddleware>,
  state: Record<string, unknown>,
  handlerOverride?: (req: any) => any,
): Promise<{
  result: any;
  capturedRequest: { messages: BaseMessage[]; [key: string]: any } | null;
}> {
  const messages = (state.messages ?? []) as BaseMessage[];
  let capturedRequest: { messages: BaseMessage[]; [key: string]: any } | null =
    null;

  const mockResponse = new AIMessage({ content: "Mock response" });

  const handler = handlerOverride
    ? (req: any) => {
        capturedRequest = req;
        return handlerOverride(req);
      }
    : (req: any) => {
        capturedRequest = req;
        return mockResponse;
      };

  const request: any = {
    messages,
    state,
    model: undefined,
    systemPrompt: "",
    systemMessage: {},
    tools: [],
    runtime: {},
  };

  const result = await middleware.wrapModelCall!(request, handler);
  return { result, capturedRequest };
}

describe("createSummarizationMiddleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("basic functionality", () => {
    it("should pass through when no messages", async () => {
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: createMockBackend(),
        trigger: { type: "messages", value: 5 },
      });

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages: [],
      });
      // Handler is called with original request (pass-through)
      expect(AIMessage.isInstance(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
    });

    it("should pass through when under trigger threshold", async () => {
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: createMockBackend(),
        trigger: { type: "messages", value: 10 },
      });

      const messages = [
        new HumanMessage({ content: "Hello" }),
        new AIMessage({ content: "Hi there!" }),
      ];

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });
      expect(AIMessage.isInstance(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      // Messages should be passed through unchanged
      expect(capturedRequest!.messages).toHaveLength(2);
    });

    it("should not summarize when no trigger configured", async () => {
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: createMockBackend(),
        // No trigger configured
      });

      const messages = Array.from(
        { length: 100 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });
      expect(AIMessage.isInstance(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
    });
  });

  describe("message count trigger", () => {
    it("should trigger summarization when message count exceeds threshold", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      // Should return a Command with summarization event
      expect(isCommand(result)).toBe(true);
      const cmd = result as any;
      expect(cmd.update).toBeDefined();
      expect(cmd.update._summarizationEvent).toBeDefined();

      // Handler should have been called with summarized messages
      expect(capturedRequest).not.toBeNull();
      // Should have summary message + 2 preserved messages
      expect(capturedRequest!.messages).toHaveLength(3);
      // First message should be the summary
      expect(HumanMessage.isInstance(capturedRequest!.messages[0])).toBe(true);
      expect(capturedRequest!.messages[0].content).toContain("summary");
    });
  });

  describe("token count trigger", () => {
    it("should trigger summarization when token count exceeds threshold", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "tokens", value: 100 }, // Low threshold for testing
        keep: { type: "messages", value: 2 },
      });

      // Create messages with enough content to exceed token threshold
      const messages = Array.from(
        { length: 10 },
        (_, i) =>
          new HumanMessage({
            content: `Message ${i} with some extra content to increase token count`,
          }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      expect(capturedRequest!.messages).toBeDefined();
    });
  });

  describe("fraction trigger", () => {
    it("should trigger summarization when token count exceeds fraction of maxInputTokens", async () => {
      const mockBackend = createMockBackend();

      // Create a mock model with profile containing low maxInputTokens
      const mockModelWithProfile = {
        profile: {
          maxInputTokens: 200, // Low threshold for testing (100 tokens = 50%)
        },
        async invoke(_messages: any) {
          return {
            content: "This is a summary of the conversation.",
          };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModelWithProfile as any,
        backend: mockBackend,
        trigger: { type: "fraction", value: 0.5 }, // 50% of maxInputTokens
        keep: { type: "messages", value: 2 },
      });

      // Create messages with enough content to exceed 100 tokens (50% of 200)
      const messages = Array.from(
        { length: 10 },
        (_, i) =>
          new HumanMessage({
            content: `Message ${i} with some extra content to increase token count`,
          }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      // Should have summary message + 2 preserved messages
      expect(capturedRequest!.messages).toHaveLength(3);
    });

    it("should not trigger fraction-based summarization when model has no profile", async () => {
      const mockBackend = createMockBackend();

      // Create a mock model WITHOUT a profile (no maxInputTokens)
      const mockModelWithoutProfile = {
        async invoke(_messages: any) {
          return {
            content: "This is a summary of the conversation.",
          };
        },
        // No profile property
      };

      const middleware = createSummarizationMiddleware({
        model: mockModelWithoutProfile as any,
        backend: mockBackend,
        trigger: { type: "fraction", value: 0.5 },
        keep: { type: "messages", value: 2 },
        // maxInputTokens is NOT provided and model has no profile
      });

      // Create messages with content
      const messages = Array.from(
        { length: 10 },
        (_, i) =>
          new HumanMessage({
            content: `Message ${i} with some extra content`,
          }),
      );

      const { result } = await callWrapModelCall(middleware, { messages });

      // Without maxInputTokens (no explicit option and no model profile), fraction trigger should not fire
      // Result should be a pass-through AIMessage, not a Command
      expect(AIMessage.isInstance(result)).toBe(true);
      expect(isCommand(result)).toBe(false);
    });

    it("should not trigger when token count is below fraction threshold", async () => {
      const mockBackend = createMockBackend();

      // Create a mock model with high maxInputTokens in profile
      const mockModelWithHighLimit = {
        profile: {
          maxInputTokens: 100000, // Very high threshold
        },
        async invoke(_messages: any) {
          return {
            content: "This is a summary of the conversation.",
          };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModelWithHighLimit as any,
        backend: mockBackend,
        trigger: { type: "fraction", value: 0.9 }, // 90% of maxInputTokens
        keep: { type: "messages", value: 2 },
      });

      // Create just a few short messages
      const messages = [
        new HumanMessage({ content: "Hello" }),
        new AIMessage({ content: "Hi" }),
      ];

      const { result } = await callWrapModelCall(middleware, { messages });

      // Token count is far below 90% of 100000, so should not trigger
      expect(AIMessage.isInstance(result)).toBe(true);
      expect(isCommand(result)).toBe(false);
    });
  });

  describe("keep policy", () => {
    it("should preserve specified number of recent messages", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 3 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      // Summary message (1) + preserved messages (3) = 4
      expect(capturedRequest!.messages).toHaveLength(4);
      // Last 3 messages should be preserved (Message 7, 8, 9)
      expect(capturedRequest!.messages[1].content).toBe("Message 7");
      expect(capturedRequest!.messages[2].content).toBe("Message 8");
      expect(capturedRequest!.messages[3].content).toBe("Message 9");
    });
  });

  describe("backend offloading", () => {
    it("should write conversation history to backend", async () => {
      const writtenContent: string[] = [];
      const mockBackend = {
        ...createMockBackend(),
        async write(path: string, content: string): Promise<WriteResult> {
          writtenContent.push(content);
          return { path };
        },
      } as unknown as BackendProtocol;

      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      await callWrapModelCall(middleware, { messages });

      expect(writtenContent.length).toBe(1);
      expect(writtenContent[0]).toContain("Summarized at");
      // Should contain the older messages that were offloaded
      expect(writtenContent[0]).toContain("Message 0");
    });

    it("should still summarize if backend write fails (matching Python behavior)", async () => {
      const mockBackend = createMockBackend({ writeError: "Write failed" });

      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      // Should still summarize even if offloading fails (to prevent context overflow).
      // This matches the Python implementation which warns but continues.
      expect(isCommand(result)).toBe(true);
      // The handler should still be called with summarized messages
      expect(capturedRequest).not.toBeNull();
      // First message should be the summary
      expect(HumanMessage.isInstance(capturedRequest!.messages[0])).toBe(true);
      expect(capturedRequest!.messages[0].content).toContain("summary");
    });
  });

  describe("summary message", () => {
    it("should include file path reference in summary message", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      const summaryMessage = capturedRequest!.messages[0];
      expect(summaryMessage.content).toContain("/conversation_history/");
      expect(summaryMessage.content).toContain("saved to");
    });

    it("should extract only text from content blocks (e.g. thinking models)", async () => {
      const mockBackend = createMockBackend();
      const blockModel = {
        async invoke(_messages: any) {
          return new AIMessage({
            content: [
              {
                type: "reasoning",
                reasoning: "internal deliberation",
                signature: "OPAQUE_SIGNATURE",
              },
              { type: "text", text: "This is a summary" },
              { type: "text", text: " of the conversation." },
            ] as any,
          });
        },
        profile: { maxInputTokens: 128000 },
      };
      const middleware = createSummarizationMiddleware({
        model: blockModel as any,
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      const summaryMessage = capturedRequest!.messages[0];
      expect(summaryMessage.content).toContain(
        "This is a summary of the conversation.",
      );
      expect(summaryMessage.content).not.toContain("OPAQUE_SIGNATURE");
      expect(summaryMessage.content).not.toContain('"type":"reasoning"');
    });

    it("should mark summary message with lc_source", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      const summaryMessage = capturedRequest!.messages[0];
      expect(summaryMessage.additional_kwargs?.lc_source).toBe("summarization");
      expect(getNotificationMetadata(summaryMessage)).toEqual({
        source: "summarization",
      });
    });
  });

  describe("summary input trimming", () => {
    it("does not trim an oversized summary input by default", async () => {
      const invoke = vi.fn(async (_messages: BaseMessage[]) => ({
        content: "Summary of the conversation.",
      }));
      const middleware = createSummarizationMiddleware({
        model: {
          profile: { maxInputTokens: 128_000 },
          invoke,
        } as any,
        backend: createMockBackend(),
        trigger: { type: "messages", value: 2 },
        keep: { type: "messages", value: 1 },
      });
      const oversizedContent = `important tool result: ${"x".repeat(20_000)}`;

      const { result } = await callWrapModelCall(middleware, {
        messages: [
          new HumanMessage({ content: oversizedContent }),
          new HumanMessage({ content: "Continue with the task." }),
        ],
      });

      expect(isCommand(result)).toBe(true);
      expect(invoke).toHaveBeenCalledOnce();
      const summaryRequest = invoke.mock.calls[0][0] as BaseMessage[];
      expect(summaryRequest[0].content).toContain(oversizedContent);
    });
  });

  describe("argument truncation", () => {
    it("leaves earlier write_file arguments whole by default", async () => {
      const middleware = createSummarizationMiddleware({
        model: fakeModel(),
        backend: createMockBackend(),
      });

      const largeContent = "x".repeat(5_000);
      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Write a file" }),
        new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "call_1",
              name: "write_file",
              args: { file_path: "/test.txt", content: largeContent },
            },
          ],
        }),
        new ToolMessage({ content: "Wrote /test.txt", tool_call_id: "call_1" }),
        ...Array.from({ length: 30 }, (_, i) =>
          i % 2 === 0
            ? new HumanMessage({ content: `message ${i}` })
            : new AIMessage({ content: `reply ${i}` }),
        ),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      const write = capturedRequest!.messages.find(
        (message) =>
          AIMessage.isInstance(message) && message.tool_calls?.length,
      ) as AIMessage;
      expect(write.tool_calls![0].args.content).toBe(largeContent);
    });

    it("should count tokens once when nothing is truncated or summarized", async () => {
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: createMockBackend(),
        trigger: { type: "messages", value: 10 },
        truncateArgsSettings: {
          trigger: { type: "tokens", value: 1_000_000 },
          keep: { type: "messages", value: 1 },
        },
      });

      const messages = [
        new HumanMessage({ content: "Hello" }),
        new AIMessage({ content: "Hi there!" }),
      ];

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(AIMessage.isInstance(result)).toBe(true);
      expect(capturedRequest?.messages).toEqual(messages);
      expect(mockCountTokensApproximately).toHaveBeenCalledTimes(1);
    });

    it("should truncate large tool call arguments", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 20 }, // High threshold so we only test truncation
        truncateArgsSettings: {
          trigger: { type: "messages", value: 3 },
          keep: { type: "messages", value: 1 },
          maxLength: 50,
          truncationText: "...(truncated)",
        },
      });

      const largeContent = "x".repeat(100);
      const messages = [
        new HumanMessage({ content: "Write a file" }),
        new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "call_1",
              name: "write_file",
              args: { path: "/test.txt", content: largeContent },
            },
          ],
        }),
        new HumanMessage({ content: "Done" }),
        new HumanMessage({ content: "Recent message" }),
      ];

      const { result, capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      // Truncation only - should pass through (no Command)
      expect(AIMessage.isInstance(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      // The truncated AI message should have truncated content
      const aiMessage = capturedRequest!.messages.find(AIMessage.isInstance);
      if (aiMessage?.tool_calls) {
        expect(aiMessage.tool_calls[0].args.content).toContain(
          "...(truncated)",
        );
        expect(aiMessage.tool_calls[0].args.content.length).toBeLessThan(
          largeContent.length,
        );
      }
    });
  });

  describe("multiple triggers", () => {
    it("should support array of triggers", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: [
          { type: "messages", value: 100 }, // Won't trigger
          { type: "tokens", value: 50 }, // Should trigger (low threshold)
        ],
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) =>
          new HumanMessage({ content: `Message ${i} with some content` }),
      );

      const { result } = await callWrapModelCall(middleware, { messages });

      expect(isCommand(result)).toBe(true);
    });
  });

  describe("backend factory", () => {
    it("should work with backend factory function", async () => {
      const mockBackend = createMockBackend();
      const backendFactory = vi.fn().mockReturnValue(mockBackend);

      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: backendFactory,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      await callWrapModelCall(middleware, { messages });

      expect(backendFactory).toHaveBeenCalled();
    });
  });

  describe("custom history path", () => {
    it("should use custom history path prefix", async () => {
      let writtenPath = "";
      const mockBackend = {
        ...createMockBackend(),
        async write(path: string, _content: string): Promise<WriteResult> {
          writtenPath = path;
          return { path };
        },
        async downloadFiles(): Promise<FileDownloadResponse[]> {
          return [
            { path: writtenPath, error: "file_not_found", content: null },
          ];
        },
      } as unknown as BackendProtocol;

      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
        historyPathPrefix: "/custom/history",
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      await callWrapModelCall(middleware, { messages });

      expect(writtenPath).toContain("/custom/history/");
    });
  });

  describe("summarization event tracking", () => {
    it("should return Command with _summarizationEvent on summarization", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result } = await callWrapModelCall(middleware, { messages });

      expect(isCommand(result)).toBe(true);
      const cmd = result as any;
      const event = cmd.update._summarizationEvent as SummarizationEvent;
      expect(event).toBeDefined();
      expect(event.cutoffIndex).toBe(8); // 10 messages - 2 kept = 8
      expect(HumanMessage.isInstance(event.summaryMessage)).toBe(true);
      expect(event.filePath).not.toBeNull();
    });

    it("writes new history without downloading and appends for a persisted session", async () => {
      const mockBackend = createMockBackend();
      const download = vi.spyOn(mockBackend, "downloadFiles");
      const write = vi.spyOn(mockBackend, "write");
      const edit = vi.spyOn(mockBackend, "edit");
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result } = await callWrapModelCall(middleware, { messages });
      expect(isCommand(result)).toBe(true);
      const { _summarizationSessionId, _summarizationEvent } = result.update;
      const path = `/conversation_history/${_summarizationSessionId}.md`;
      expect(_summarizationEvent.filePath).toBe(path);
      expect(download).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledWith(
        path,
        expect.stringContaining("Message 0"),
      );

      const { result: independent } = await callWrapModelCall(middleware, {
        messages,
      });
      expect(independent.update._summarizationSessionId).not.toBe(
        _summarizationSessionId,
      );
      expect(download).not.toHaveBeenCalled();

      const existing = write.mock.calls[0][1];
      download.mockResolvedValueOnce([
        { path, content: new TextEncoder().encode(existing), error: null },
      ]);
      const { result: next } = await callWrapModelCall(middleware, {
        messages: [
          ...messages,
          ...messages.map((_, i) => new HumanMessage(`Next ${i}`)),
        ],
        _summarizationSessionId,
        _summarizationEvent,
      });
      expect(next.update._summarizationEvent.filePath).toBe(path);
      expect(download).toHaveBeenCalledExactlyOnceWith([path]);
      expect(edit).toHaveBeenCalledWith(
        path,
        existing,
        expect.stringContaining("Next 0"),
        undefined,
      );
      expect(edit.mock.calls[0][2].startsWith(existing)).toBe(true);

      const nextMessages = [
        ...messages,
        ...messages.map((_, i) => new HumanMessage(`Later ${i}`)),
      ];
      download.mockRejectedValueOnce(new Error("Temporary download failure"));
      const { result: failedAppend } = await callWrapModelCall(middleware, {
        ...next.update,
        messages: [...messages, ...nextMessages],
      });
      expect(failedAppend.update._summarizationEvent.filePath).toBeNull();
      expect(write).toHaveBeenCalledTimes(2);

      const appended = edit.mock.calls[0][2];
      download.mockResolvedValueOnce([
        { path, content: new TextEncoder().encode(appended), error: null },
      ]);
      const { result: recovered } = await callWrapModelCall(middleware, {
        ...failedAppend.update,
        messages: [...messages, ...nextMessages, ...messages],
      });
      expect(recovered.update._summarizationEvent.filePath).toBe(path);
      expect(download).toHaveBeenCalledTimes(3);
      expect(edit.mock.calls[1][2].startsWith(appended)).toBe(true);
      expect(write).toHaveBeenCalledTimes(2);
    });

    it("writes directly for a pre-seeded session ID and retries a failed first write without downloading", async () => {
      const mockBackend = createMockBackend();
      const download = vi.spyOn(mockBackend, "downloadFiles");
      const write = vi
        .spyOn(mockBackend, "write")
        .mockResolvedValueOnce({ error: "Temporary write failure" });
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });
      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage(`Message ${i}`),
      );
      const sessionId = "session_deadbeef";
      const path = `/conversation_history/${sessionId}.md`;
      const { result: first } = await callWrapModelCall(middleware, {
        messages,
        _summarizationSessionId: sessionId,
      });
      expect(first.update._summarizationEvent.filePath).toBeNull();
      expect(first.update._summarizationSessionId).toBe(sessionId);

      const { result: retry } = await callWrapModelCall(middleware, {
        ...first.update,
        messages: [...messages, ...messages],
      });
      expect(retry.update._summarizationEvent.filePath).toBe(path);
      expect(write.mock.calls.map(([filePath]) => filePath)).toEqual([
        path,
        path,
      ]);
      expect(download).not.toHaveBeenCalled();
    });
  });

  describe("chained summarization", () => {
    it("should compute cutoff index correctly across three chained summarizations", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      function makeStateMessages(n: number): BaseMessage[] {
        return Array.from({ length: n }, (_, i) =>
          i % 2 === 0
            ? new HumanMessage({ content: `S${i}`, id: `s${i}` })
            : new AIMessage({ content: `S${i}`, id: `s${i}` }),
        );
      }

      // --- Round 1: first summarization, no previous event ---
      // State: [S0..S7] (8 messages), cutoff = 8 - 2 = 6
      // Preserved: [S6, S7]. Event: cutoffIndex=6
      const { result: result1, capturedRequest: req1 } =
        await callWrapModelCall(middleware, {
          messages: makeStateMessages(8),
        });

      expect(isCommand(result1)).toBe(true);
      const event1 = (result1 as any).update
        ._summarizationEvent as SummarizationEvent;
      expect(event1.cutoffIndex).toBe(6);
      expect(req1).not.toBeNull();
      // Captured request should have [summary, S6, S7]
      expect(
        req1!.messages.slice(1).map((m: BaseMessage) => m.content),
      ).toEqual(["S6", "S7"]);

      // --- Round 2: second summarization, feed back event from round 1 ---
      // State: [S0..S13] (14 messages)
      // effective = [summary_1, S6..S13] (9 messages), effective cutoff = 9 - 2 = 7
      // state_cutoff = 6 + 7 - 1 = 12. Preserved: [S12, S13]
      const { result: result2, capturedRequest: req2 } =
        await callWrapModelCall(middleware, {
          messages: makeStateMessages(14),
          _summarizationEvent: event1,
        });

      expect(isCommand(result2)).toBe(true);
      const event2 = (result2 as any).update
        ._summarizationEvent as SummarizationEvent;
      expect(event2.cutoffIndex).toBe(12);
      expect(req2).not.toBeNull();
      expect(
        req2!.messages.slice(1).map((m: BaseMessage) => m.content),
      ).toEqual(["S12", "S13"]);

      // --- Round 3: third summarization, feed back event from round 2 ---
      // State: [S0..S19] (20 messages)
      // effective = [summary_2, S12..S19] (9 messages), effective cutoff = 9 - 2 = 7
      // state_cutoff = 12 + 7 - 1 = 18. Preserved: [S18, S19]
      const { result: result3, capturedRequest: req3 } =
        await callWrapModelCall(middleware, {
          messages: makeStateMessages(20),
          _summarizationEvent: event2,
        });

      expect(isCommand(result3)).toBe(true);
      const event3 = (result3 as any).update
        ._summarizationEvent as SummarizationEvent;
      expect(event3.cutoffIndex).toBe(18);
      expect(req3).not.toBeNull();
      expect(
        req3!.messages.slice(1).map((m: BaseMessage) => m.content),
      ).toEqual(["S18", "S19"]);
    });
  });

  describe("safe cutoff for tool call/result pairs", () => {
    it("should not split AI tool_call from its ToolMessage responses", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        // keep: 3 messages would normally place the cutoff at index 7 (10 - 3)
        // but if message[7] is a ToolMessage, it should adjust
        keep: { type: "messages", value: 3 },
      });

      // Create a conversation where the naive cutoff (index 7) lands on a ToolMessage
      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Message 0" }),
        new AIMessage({ content: "Message 1" }),
        new HumanMessage({ content: "Message 2" }),
        new AIMessage({ content: "Message 3" }),
        new HumanMessage({ content: "Message 4" }),
        new AIMessage({ content: "Message 5" }),
        // Index 6: AIMessage with tool calls
        new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "tool_call_1",
              name: "read_file",
              args: { path: "/test.txt" },
            },
          ],
        }),
        // Index 7: ToolMessage (naive cutoff would land here, splitting the pair)
        new ToolMessage({
          content: "file contents",
          tool_call_id: "tool_call_1",
        }),
        new HumanMessage({ content: "Message 8" }),
        new AIMessage({ content: "Message 9" }),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      // The cutoff should be adjusted so the AIMessage (index 6) and its
      // ToolMessage (index 7) stay together in the preserved set.
      // Safe cutoff moves back to index 6, so preserved = [AI+tool_calls, ToolMessage, msg8, msg9]
      // The summary message is prepended, so total = 5
      const preservedMessages = capturedRequest!.messages.slice(1); // skip summary
      expect(preservedMessages.length).toBe(4);
      // Verify no orphaned ToolMessages
      for (const msg of preservedMessages) {
        if (ToolMessage.isInstance(msg)) {
          // Find the corresponding AIMessage with matching tool_call
          const toolCallId = msg.tool_call_id;
          const hasMatchingAI = preservedMessages.some(
            (m) =>
              AIMessage.isInstance(m) &&
              m.tool_calls?.some((tc) => tc.id === toolCallId),
          );
          expect(hasMatchingAI).toBe(true);
        }
      }
    });

    it("should handle multiple consecutive ToolMessages", async () => {
      const mockBackend = createMockBackend();
      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      // Naive cutoff at index 8 (10 - 2) lands on a ToolMessage
      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Message 0" }),
        new AIMessage({ content: "Message 1" }),
        new HumanMessage({ content: "Message 2" }),
        new AIMessage({ content: "Message 3" }),
        new HumanMessage({ content: "Message 4" }),
        new AIMessage({ content: "Message 5" }),
        // Index 6: AIMessage with multiple tool calls
        new AIMessage({
          content: "",
          tool_calls: [
            { id: "tc_1", name: "read_file", args: { path: "/a.txt" } },
            { id: "tc_2", name: "read_file", args: { path: "/b.txt" } },
          ],
        }),
        // Index 7: First ToolMessage
        new ToolMessage({
          content: "file a contents",
          tool_call_id: "tc_1",
        }),
        // Index 8: Second ToolMessage (naive cutoff lands here)
        new ToolMessage({
          content: "file b contents",
          tool_call_id: "tc_2",
        }),
        new HumanMessage({ content: "Message 9" }),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      const preservedMessages = capturedRequest!.messages.slice(1);
      // Safe cutoff should move back to include the AIMessage at index 6
      // Preserved: [AI+tool_calls, ToolMsg1, ToolMsg2, msg9] = 4 messages
      expect(preservedMessages.length).toBe(4);
      // Verify all ToolMessages have matching AI tool_calls
      for (const msg of preservedMessages) {
        if (ToolMessage.isInstance(msg)) {
          const toolCallId = msg.tool_call_id;
          const hasMatchingAI = preservedMessages.some(
            (m) =>
              AIMessage.isInstance(m) &&
              m.tool_calls?.some((tc) => tc.id === toolCallId),
          );
          expect(hasMatchingAI).toBe(true);
        }
      }
    });
  });

  describe("ContextOverflowError handling", () => {
    it("should catch ContextOverflowError and fall back to summarization", async () => {
      const mockBackend = createMockBackend();
      let callCount = 0;

      const mockModel = {
        profile: { maxInputTokens: 200 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "tokens", value: 999999 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 8 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(
        middleware,
        { messages },
        () => {
          callCount++;
          if (callCount === 1) {
            throw new ContextOverflowError("prompt is too long");
          }
          return new AIMessage({ content: "OK" });
        },
      );

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      expect(capturedRequest!.messages[0].content).toContain("summary");
      expect(callCount).toBe(2);
    });

    it("should re-summarize all messages when handler overflows after initial summarization", async () => {
      const mockBackend = createMockBackend();
      const write = vi.spyOn(mockBackend, "write");
      const edit = vi.spyOn(mockBackend, "edit");
      const download = vi
        .spyOn(mockBackend, "downloadFiles")
        .mockImplementation(async ([path]) => {
          const [, content] = write.mock.calls[0];
          return [
            { path, content: new TextEncoder().encode(content), error: null },
          ];
        });
      let callCount = 0;

      const mockModel = {
        profile: { maxInputTokens: 200 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      // Use a high token trigger so proactive summarization does NOT fire.
      // The first ContextOverflowError from the handler (callCount=1)
      // triggers emergency summarization inside wrapModelCall, which calls
      // performSummarization. Inside performSummarization the handler is
      // retried (callCount=2) and throws again → re-summarization happens,
      // then handler is retried a final time (callCount=3) and succeeds.
      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "tokens", value: 999999 },
        keep: { type: "messages", value: 3 },
      });

      const messages = Array.from(
        { length: 10 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      const { result, capturedRequest } = await callWrapModelCall(
        middleware,
        { messages },
        () => {
          callCount++;
          if (callCount <= 2) {
            throw new ContextOverflowError("prompt is too long");
          }
          return new AIMessage({ content: "OK" });
        },
      );

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      // After re-summarization, should have only the summary message
      expect(capturedRequest!.messages).toHaveLength(1);
      expect(capturedRequest!.messages[0].content).toContain("summary");
      expect(callCount).toBe(3);
      const [path, content] = write.mock.calls[0];
      expect(write).toHaveBeenCalledTimes(1);
      expect(download).toHaveBeenCalledExactlyOnceWith([path]);
      expect(edit).toHaveBeenCalledWith(
        path,
        content,
        expect.stringContaining("Message 9"),
        undefined,
      );
      expect(result.update._summarizationEvent.filePath).toBe(path);
    });
  });

  describe("token estimation calibration", () => {
    it("should calibrate multiplier after ContextOverflowError and trigger proactive summarization on subsequent calls", async () => {
      const mockBackend = createMockBackend();
      let callCount = 0;

      const mockModel = {
        profile: { maxInputTokens: 200 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "fraction", value: 0.85 },
        keep: { type: "messages", value: 2 },
      });

      const messages = Array.from(
        { length: 6 },
        (_, i) =>
          new HumanMessage({
            content: `Message ${i} with enough content to generate tokens`,
          }),
      );

      // First call: handler throws ContextOverflowError, middleware catches
      // and summarizes. This calibrates the token estimation multiplier.
      const { result: result1 } = await callWrapModelCall(
        middleware,
        { messages },
        () => {
          callCount++;
          if (callCount === 1) {
            throw new ContextOverflowError("prompt is too long");
          }
          return new AIMessage({ content: "OK" });
        },
      );

      expect(isCommand(result1)).toBe(true);

      // Second call with the same messages: the calibrated multiplier
      // should cause proactive summarization (shouldSummarize = true)
      // instead of passing through and hitting another overflow.
      callCount = 0;
      const { result: result2 } = await callWrapModelCall(
        middleware,
        { messages },
        () => {
          callCount++;
          return new AIMessage({ content: "OK" });
        },
      );

      // Should proactively summarize (return Command) without the handler
      // ever throwing ContextOverflowError
      expect(isCommand(result2)).toBe(true);
      expect(callCount).toBe(1);
    });
  });

  describe("tool result compaction", () => {
    it("should compact tool results when all messages would be summarized", async () => {
      const mockBackend = createMockBackend();

      const mockModel = {
        profile: { maxInputTokens: 500 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "messages", value: 3 },
        keep: { type: "messages", value: 1 },
      });

      const largeContent = "x".repeat(5000);
      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Analyze these files" }),
        new AIMessage({
          content: "",
          tool_calls: [
            { id: "tc1", name: "read_file", args: { path: "/a.json" } },
            { id: "tc2", name: "read_file", args: { path: "/b.json" } },
            { id: "tc3", name: "read_file", args: { path: "/c.json" } },
          ],
        }),
        new ToolMessage({
          content: largeContent,
          tool_call_id: "tc1",
          name: "read_file",
        }),
        new ToolMessage({
          content: largeContent,
          tool_call_id: "tc2",
          name: "read_file",
        }),
        new ToolMessage({
          content: largeContent,
          tool_call_id: "tc3",
          name: "read_file",
        }),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      // Should still have all messages (compacted, not summarized)
      expect(capturedRequest!.messages.length).toBe(5);
      // ToolMessage content should be truncated
      for (const msg of capturedRequest!.messages) {
        if (ToolMessage.isInstance(msg)) {
          expect(typeof msg.content).toBe("string");
          expect((msg.content as string).length).toBeLessThan(
            largeContent.length,
          );
          expect(msg.content).toContain("...(result truncated)");
        }
      }
    });

    it("should preserve AI/Tool message structure after compaction", async () => {
      const mockBackend = createMockBackend();

      const mockModel = {
        profile: { maxInputTokens: 500 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "messages", value: 3 },
        keep: { type: "messages", value: 1 },
      });

      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Analyze" }),
        new AIMessage({
          content: "",
          tool_calls: [
            { id: "tc1", name: "read_file", args: { path: "/a.json" } },
            { id: "tc2", name: "read_file", args: { path: "/b.json" } },
          ],
        }),
        new ToolMessage({
          content: "x".repeat(5000),
          tool_call_id: "tc1",
          name: "read_file",
        }),
        new ToolMessage({
          content: "x".repeat(5000),
          tool_call_id: "tc2",
          name: "read_file",
        }),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      // Every ToolMessage should still have its tool_call_id
      for (const msg of capturedRequest!.messages) {
        if (ToolMessage.isInstance(msg)) {
          expect(msg.tool_call_id).toBeDefined();
          const matchingAI = capturedRequest!.messages.find(
            (m) =>
              AIMessage.isInstance(m) &&
              m.tool_calls?.some((tc) => tc.id === msg.tool_call_id),
          );
          expect(matchingAI).toBeDefined();
        }
      }
    });

    it("should not compact when tool results are already small enough", async () => {
      const mockBackend = createMockBackend();

      const mockModel = {
        profile: { maxInputTokens: 100000 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "messages", value: 3 },
        keep: { type: "messages", value: 1 },
      });

      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Analyze" }),
        new AIMessage({
          content: "",
          tool_calls: [
            { id: "tc1", name: "read_file", args: { path: "/a.json" } },
          ],
        }),
        new ToolMessage({
          content: "small result",
          tool_call_id: "tc1",
          name: "read_file",
        }),
        new HumanMessage({ content: "Thanks" }),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      expect(capturedRequest).not.toBeNull();
      // Content should be unchanged (not truncated)
      const toolMsg = capturedRequest!.messages.find(ToolMessage.isInstance);
      if (toolMsg) {
        expect(toolMsg.content).toBe("small result");
      }
    });
  });

  describe("forward cutoff for large tool groups", () => {
    it("should advance cutoff forward past entire AI/Tool group when backward adjustment is too large", async () => {
      const mockBackend = createMockBackend();

      const mockModel = {
        profile: { maxInputTokens: 500 },
        async invoke() {
          return { content: "Summary of conversation." };
        },
      };

      const middleware = createSummarizationMiddleware({
        model: mockModel as any,
        backend: mockBackend,
        trigger: { type: "messages", value: 5 },
        keep: { type: "messages", value: 2 },
      });

      // Single AIMessage with many tool calls — backward adjustment would
      // move from index ~8 all the way to index 1, which is more than half.
      // Large tool results ensure compaction actually modifies them.
      const largeContent = "x".repeat(5000);
      const toolCalls = Array.from({ length: 8 }, (_, i) => ({
        id: `tc_${i}`,
        name: "read_file",
        args: { path: `/file${i}.txt` },
      }));

      const messages: BaseMessage[] = [
        new HumanMessage({ content: "Read all files" }),
        new AIMessage({ content: "", tool_calls: toolCalls }),
        ...toolCalls.map(
          (tc) =>
            new ToolMessage({
              content: largeContent,
              tool_call_id: tc.id,
              name: "read_file",
            }),
        ),
      ];

      const { capturedRequest } = await callWrapModelCall(middleware, {
        messages,
      });

      // With forward advancement, all messages are in the summarized set.
      // Compaction should kick in instead of full summarization, preserving
      // the AI/Tool message structure with truncated tool results.
      expect(capturedRequest).not.toBeNull();
      expect(capturedRequest!.messages.length).toBe(messages.length);
      // Tool results should be truncated
      for (const msg of capturedRequest!.messages) {
        if (ToolMessage.isInstance(msg)) {
          expect((msg.content as string).length).toBeLessThan(
            largeContent.length,
          );
          expect(msg.content).toContain("...(result truncated)");
        }
      }
    });
  });

  describe("runtime model/provider routing", () => {
    it("should use request.model when creating summaries", async () => {
      const mockBackend = createMockBackend();

      const invoke = vi.fn(async (_messages: any) => {
        return { content: "Summary from runtime-selected provider." };
      });

      const requestModel = {
        profile: { maxInputTokens: 128000 },
        invoke,
      };

      const middleware = createSummarizationMiddleware({
        model: "gpt-4o-mini",
        backend: mockBackend,
        trigger: { type: "messages", value: 3 },
        keep: { type: "messages", value: 1 },
      });

      const messages = Array.from(
        { length: 5 },
        (_, i) => new HumanMessage({ content: `Message ${i}` }),
      );

      let capturedRequest: {
        messages: BaseMessage[];
        [key: string]: any;
      } | null = null;

      const request: any = {
        messages,
        state: { messages },
        model: requestModel,
        systemPrompt: "",
        systemMessage: {},
        tools: [],
        runtime: {},
      };

      const result = await middleware.wrapModelCall!(request, (req: any) => {
        capturedRequest = req;
        return new AIMessage({ content: "Mock response" });
      });

      expect(isCommand(result)).toBe(true);
      expect(capturedRequest).not.toBeNull();
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledWith(expect.any(Array), {
        tags: ["nostream"],
      });
    });
  });

  describe("streaming", () => {
    it("keeps the summary model's output off the messages stream", async () => {
      const reply = (messages: BaseMessage[]) =>
        new AIMessage(
          messages[0].text.startsWith("SUMMARIZE")
            ? "private summary"
            : "visible answer",
        );
      const model = fakeModel().respond(reply).respond(reply);

      const agent = createAgent({
        model,
        tools: [],
        middleware: [
          createSummarizationMiddleware({
            backend: createMockBackend(),
            summaryPrompt: "SUMMARIZE {conversation}",
            trigger: { type: "messages", value: 3 },
            keep: { type: "messages", value: 1 },
          }),
        ],
      });

      const streamed: string[] = [];
      for await (const [message] of await agent.stream(
        {
          messages: [
            new HumanMessage("one"),
            new AIMessage("two"),
            new HumanMessage("three"),
            new AIMessage("four"),
            new HumanMessage("five"),
          ],
        },
        { streamMode: "messages" },
      )) {
        streamed.push(message.text);
      }

      expect(
        model.callCount,
        "the summary call and the answer call both ran",
      ).toBe(2);
      expect(streamed).toEqual(["visible answer"]);
    });
  });

  describe("structured responses", () => {
    const answerSchema = z.object({ answer: z.string() }).meta({
      title: "answer",
    });

    const longConversation = () => [
      new HumanMessage("one"),
      new AIMessage("two"),
      new HumanMessage("three"),
      new AIMessage("four"),
      new HumanMessage("five"),
    ];

    const makeSummarization = (trigger = 3, keep = 1) =>
      createSummarizationMiddleware({
        backend: createMockBackend(),
        summaryPrompt: "SUMMARIZE {conversation}",
        trigger: { type: "messages", value: trigger },
        keep: { type: "messages", value: keep },
      });

    const answerToolCall = (answer: string, id = "s1") =>
      new AIMessage({
        content: "",
        tool_calls: [
          { name: "answer", id, args: { answer }, type: "tool_call" },
        ],
      });

    const replyOnAnswer =
      (makeAnswer: () => AIMessage) => (messages: BaseMessage[]) =>
        messages[0].text.startsWith("SUMMARIZE")
          ? new AIMessage("condensed summary")
          : makeAnswer();

    it("preserves providerStrategy structuredResponse when summarization triggers", async () => {
      const reply = replyOnAnswer(() => new AIMessage('{"answer":"42"}'));
      const model = fakeModel().respond(reply).respond(reply);

      const agent = createAgent({
        model,
        tools: [],
        responseFormat: providerStrategy(answerSchema),
        middleware: [makeSummarization()],
      });

      const result = await agent.invoke({ messages: longConversation() });

      expect(model.callCount).toBe(2);
      expect(result.structuredResponse).toEqual({ answer: "42" });
    });

    it("preserves toolStrategy structuredResponse and its synthetic messages when summarization triggers", async () => {
      const reply = replyOnAnswer(() => answerToolCall("42"));
      const model = fakeModel().respond(reply).respond(reply);

      const agent = createAgent({
        model,
        tools: [],
        responseFormat: toolStrategy(answerSchema),
        middleware: [makeSummarization()],
      });

      const result = await agent.invoke({ messages: longConversation() });

      expect(model.callCount).toBe(2);
      expect(result.structuredResponse).toEqual({ answer: "42" });
      const extracted = result.messages.find(
        (m): m is ToolMessage =>
          ToolMessage.isInstance(m) && m.name === "answer",
      );
      expect(extracted).toBeDefined();
      expect(extracted?.tool_call_id).toBe("s1");
      expect(extracted?.content).toBe('{"answer":"42"}');
      expect(result.messages.at(-1)?.text).toBe(
        'Returning structured response: {"answer":"42"}',
      );
    });

    it("preserves structuredResponse in createDeepAgent when summarization triggers", async () => {
      const reply = replyOnAnswer(() => answerToolCall("deep-42"));
      const model = fakeModel().respond(reply).respond(reply);

      const agent = createDeepAgent({
        model,
        responseFormat: toolStrategy(answerSchema),
        middleware: [makeSummarization()],
      });

      const result = await agent.invoke({ messages: longConversation() });

      expect(model.callCount).toBe(2);
      expect(result.structuredResponse).toEqual({ answer: "deep-42" });
    });

    it("preserves structuredResponse after a ContextOverflowError re-summarization retry", async () => {
      let answerCalls = 0;
      const recordedAnswerBatches: BaseMessage[][] = [];
      const reply = (messages: BaseMessage[]) => {
        if (messages[0].text.startsWith("SUMMARIZE")) {
          return new AIMessage(`summary-${answerCalls + 1}`);
        }
        answerCalls += 1;
        recordedAnswerBatches.push(messages);
        if (answerCalls === 1) {
          throw new ContextOverflowError("prompt is too long");
        }
        return new AIMessage('{"answer":"recovered"}');
      };
      const model = fakeModel()
        .respond(reply)
        .respond(reply)
        .respond(reply)
        .respond(reply);

      const agent = createAgent({
        model,
        tools: [],
        responseFormat: providerStrategy(answerSchema),
        middleware: [makeSummarization(3, 2)],
      });

      const result = await agent.invoke({ messages: longConversation() });

      expect(model.callCount).toBe(4);
      expect(answerCalls).toBe(2);
      // Retry collapses to the re-summarized single message.
      expect(recordedAnswerBatches[1]).toHaveLength(1);
      expect(recordedAnswerBatches[1][0].text).toContain("summary-2");
      expect(result.structuredResponse).toEqual({ answer: "recovered" });
      expect(result.messages.at(-1)?.text).toBe('{"answer":"recovered"}');
    });

    it("persists summarization state on a tool turn and preserves structuredResponse when a later structured turn also summarizes", async () => {
      const lookup = tool(async () => "fact: 42", {
        name: "lookup",
        description: "Look up a fact",
        schema: z.object({}),
      });

      const summaryPrompts: string[] = [];
      const model = fakeModel()
        .respond((messages) => {
          summaryPrompts.push(messages[0].text);
          return new AIMessage("summary-turn-1");
        })
        .respond(
          () =>
            new AIMessage({
              content: "",
              tool_calls: [
                { name: "lookup", id: "t1", args: {}, type: "tool_call" },
              ],
            }),
        )
        .respond((messages) => {
          summaryPrompts.push(messages[0].text);
          return new AIMessage("summary-turn-2");
        })
        .respond(() => answerToolCall("42"));

      const agent = createAgent({
        model,
        tools: [lookup],
        responseFormat: toolStrategy(answerSchema),
        // Turn 1: 5 msgs >= 4 -> summarizes and persists _summarizationEvent ([summary-1, "five"]).
        // Turn 2: [summary-1, "five", ai(lookup), tool("fact: 42")] = 4 msgs >= 4 -> summarizes again
        // on the structured-output turn itself.
        middleware: [makeSummarization(4, 1)],
      });

      const result = await agent.invoke({ messages: longConversation() });

      expect(model.callCount).toBe(4);
      expect(summaryPrompts).toHaveLength(2);
      // Second summarization starts from Turn 1's persisted summary rather than raw early turns.
      expect(summaryPrompts[1]).toContain("summary-turn-1");
      expect(summaryPrompts[1]).not.toContain("Human: one");
      expect(result.structuredResponse).toEqual({ answer: "42" });
    });

    it("re-summarizes cleanly on a subsequent checkpointed turn after a structured-output turn", async () => {
      let summaryCount = 0;
      const summaryPrompts: string[] = [];
      const makeReply = (answer: string) => (messages: BaseMessage[]) => {
        if (messages[0].text.startsWith("SUMMARIZE")) {
          summaryCount += 1;
          summaryPrompts.push(messages[0].text);
          return new AIMessage(`summary-${summaryCount}`);
        }
        return new AIMessage(JSON.stringify({ answer }));
      };

      const turn1Reply = makeReply("turn-1");
      const turn2Reply = makeReply("turn-2");
      const model = fakeModel()
        .respond(turn1Reply)
        .respond(turn1Reply)
        .respond(turn2Reply)
        .respond(turn2Reply);

      const agent = createAgent({
        model,
        tools: [],
        checkpointer: new MemorySaver(),
        responseFormat: providerStrategy(answerSchema),
        middleware: [makeSummarization(3, 1)],
      });
      const config = { configurable: { thread_id: "structured-multi-turn" } };

      const first = await agent.invoke(
        { messages: longConversation() },
        config,
      );
      expect(first.structuredResponse).toEqual({ answer: "turn-1" });

      // _summarizationEvent is not persisted on the structured turn, so turn 2
      // re-summarizes from the checkpointed history and returns its structured output.
      const second = await agent.invoke(
        { messages: [new HumanMessage("follow up")] },
        config,
      );
      expect(second.structuredResponse).toEqual({ answer: "turn-2" });
      expect(model.callCount).toBe(4);
      expect(summaryCount).toBe(2);
      expect(summaryPrompts[1]).toContain("Human: one");
      expect(summaryPrompts[1]).toContain('{"answer":"turn-1"}');
    });
  });
});
