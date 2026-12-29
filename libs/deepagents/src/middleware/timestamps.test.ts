import { describe, expect, it, vi } from "vitest";
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import {
  Command,
  isCommand,
  messagesStateReducer as addMessages,
} from "@langchain/langgraph";
import { createMiddleware, tool } from "langchain";
import { z } from "zod/v4";

import { createDeepAgent } from "../agent.js";
import {
  createMessageTimestampMiddleware,
  formatTurnContextTag,
  getMessageTimestamp,
} from "./timestamps.js";

function makeSequentialClock(isoStrings: string[]): () => Date {
  let index = 0;
  return () => {
    const value = isoStrings[Math.min(index, isoStrings.length - 1)];
    index += 1;
    return new Date(value);
  };
}

function getHook<T>(middleware: unknown, name: string): T {
  const hook = (middleware as Record<string, unknown>)[name];
  if (typeof hook === "function") {
    return hook as T;
  }
  if (
    typeof hook === "object" &&
    hook !== null &&
    "hook" in hook &&
    typeof (hook as { hook?: unknown }).hook === "function"
  ) {
    return (hook as { hook: T }).hook;
  }
  throw new Error(`Expected middleware hook "${name}" to exist`);
}

describe("formatTurnContextTag", () => {
  it("formats UTC ISO timestamps without subseconds and computes weekday", () => {
    expect(formatTurnContextTag("2026-12-29T18:59:00.123Z")).toBe(
      '<turn_context timestamp="2026-12-29T18:59:00Z" day="Tuesday" />',
    );
    expect(formatTurnContextTag("2026-12-29T18:59:00Z")).toBe(
      '<turn_context timestamp="2026-12-29T18:59:00Z" day="Tuesday" />',
    );
  });

  it("formats offset ISO timestamps preserving offset and computing weekday in that offset", () => {
    expect(formatTurnContextTag("2026-12-29T10:59:00.500-08:00")).toBe(
      '<turn_context timestamp="2026-12-29T10:59:00-08:00" day="Tuesday" />',
    );
    // 2026-12-30T01:00:00+09:00 is Tuesday in UTC, but Wednesday in +09:00
    expect(formatTurnContextTag("2026-12-30T01:00:00+09:00")).toBe(
      '<turn_context timestamp="2026-12-30T01:00:00+09:00" day="Wednesday" />',
    );
  });

  it("falls back to timestamp-only tag for unparseable or invalid timestamps and escapes quotes", () => {
    expect(formatTurnContextTag("not-a-timestamp")).toBe(
      '<turn_context timestamp="not-a-timestamp" />',
    );
    expect(formatTurnContextTag("2026-02-30T12:00:00Z")).toBe(
      '<turn_context timestamp="2026-02-30T12:00:00Z" />',
    );
    expect(formatTurnContextTag('bad "quote"')).toBe(
      '<turn_context timestamp="bad &quot;quote&quot;" />',
    );
  });
});

describe("createMessageTimestampMiddleware", () => {
  it("has the expected middleware name", () => {
    const mw = createMessageTimestampMiddleware();
    expect(mw.name).toBe("MessageTimestampMiddleware");
  });

  describe("beforeModel", () => {
    it("stamps unstamped HumanMessages once and updates in place by ID", async () => {
      const clock = makeSequentialClock([
        "2026-12-29T18:59:00.123Z",
        "2026-12-29T19:05:00.000Z",
      ]);
      const mw = createMessageTimestampMiddleware({ clock });
      const beforeModel = getHook<
        (state: {
          messages: BaseMessage[];
        }) => { messages: BaseMessage[] } | undefined
      >(mw, "beforeModel");

      const h1 = new HumanMessage({ content: "first", id: "h-1" });
      const a1 = new AIMessage({ content: "reply", id: "a-1" });
      const update1 = beforeModel({ messages: [h1, a1] });

      expect(update1).toBeDefined();
      expect(update1?.messages).toHaveLength(1);
      expect(update1?.messages[0].id).toBe("h-1");
      expect(getMessageTimestamp(update1!.messages[0])).toBe(
        "2026-12-29T18:59:00.123Z",
      );
      // Original message is never mutated
      expect(getMessageTimestamp(h1)).toBeUndefined();

      const state1 = addMessages([h1, a1], update1!.messages);
      expect(state1).toHaveLength(2);
      expect(getMessageTimestamp(state1[0])).toBe("2026-12-29T18:59:00.123Z");

      // Re-running with all HumanMessages stamped is a no-op
      expect(beforeModel({ messages: state1 })).toBeUndefined();

      // Mid-run new HumanMessage gets stamped without re-stamping earlier one
      const h2 = new HumanMessage({ content: "second", id: "h-2" });
      const update2 = beforeModel({ messages: [...state1, h2] });
      expect(update2?.messages).toHaveLength(1);
      expect(update2?.messages[0].id).toBe("h-2");
      expect(getMessageTimestamp(update2!.messages[0])).toBe(
        "2026-12-29T19:05:00.000Z",
      );

      const state2 = addMessages([...state1, h2], update2!.messages);
      expect(state2).toHaveLength(3);
      expect(getMessageTimestamp(state2[0])).toBe("2026-12-29T18:59:00.123Z");
      expect(getMessageTimestamp(state2[2])).toBe("2026-12-29T19:05:00.000Z");
    });

    it("preserves caller-supplied timestamp on HumanMessage", () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T20:00:00Z"),
      });
      const beforeModel = getHook<
        (state: {
          messages: BaseMessage[];
        }) => { messages: BaseMessage[] } | undefined
      >(mw, "beforeModel");

      const callerStamped = new HumanMessage({
        content: "hello",
        id: "h-caller",
      });
      (callerStamped as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T10:59:00-08:00";

      expect(beforeModel({ messages: [callerStamped] })).toBeUndefined();
      expect(getMessageTimestamp(callerStamped)).toBe(
        "2026-12-29T10:59:00-08:00",
      );
    });

    it("uses REMOVE_ALL_MESSAGES fallback when a HumanMessage lacks an id", () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T18:59:00.000Z"),
      });
      const beforeModel = getHook<
        (state: {
          messages: BaseMessage[];
        }) => { messages: BaseMessage[] } | undefined
      >(mw, "beforeModel");

      const sys = new SystemMessage("rules");
      const humanNoId = new HumanMessage("hi without id");
      const update = beforeModel({ messages: [sys, humanNoId] });

      expect(update).toBeDefined();
      expect(update?.messages[0].type).toBe("remove");
      const reduced = addMessages([sys, humanNoId], update!.messages);
      expect(reduced).toHaveLength(2);
      expect(getMessageTimestamp(reduced[1])).toBe("2026-12-29T18:59:00.000Z");
    });
  });

  describe("wrapModelCall", () => {
    it("renders turn_context tags on HumanMessage copies for string and array content without mutating state", async () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T19:00:00.000Z"),
      });
      const wrapModelCall = getHook<
        (
          req: { messages: BaseMessage[] },
          handler: (req: { messages: BaseMessage[] }) => Promise<AIMessage>,
        ) => Promise<AIMessage>
      >(mw, "wrapModelCall");

      const humanStr = new HumanMessage({ content: "Hello world", id: "h-1" });
      (humanStr as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:00.123Z";

      const humanEmpty = new HumanMessage({ content: "", id: "h-empty" });
      (humanEmpty as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:00Z";

      const humanArr = new HumanMessage({
        content: [{ type: "text", text: "Block content" }],
        id: "h-2",
      });
      (humanArr as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T10:59:00.500-08:00";

      const humanUnstamped = new HumanMessage({
        content: "No stamp",
        id: "h-3",
      });
      const sys = new SystemMessage("System prompt");
      const prevAi = new AIMessage({ content: "Prior reply", id: "a-0" });
      (prevAi as AIMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:30Z";
      const prevTool = new ToolMessage({
        content: "Tool output",
        tool_call_id: "c-1",
        id: "t-0",
      });
      (prevTool as ToolMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:31Z";

      let seenMessages: BaseMessage[] = [];
      const response = await wrapModelCall(
        {
          messages: [
            sys,
            humanStr,
            humanEmpty,
            humanArr,
            humanUnstamped,
            prevAi,
            prevTool,
          ],
        },
        async (req) => {
          seenMessages = req.messages;
          return new AIMessage({ content: "Model reply", id: "a-1" });
        },
      );

      // System, unstamped human, AI, and Tool messages stay untouched
      expect(seenMessages[0]).toBe(sys);
      expect(seenMessages[4]).toBe(humanUnstamped);
      expect(seenMessages[5]).toBe(prevAi);
      expect(seenMessages[6]).toBe(prevTool);

      // String HumanMessage gets tag + newline + content
      expect(seenMessages[1].content).toBe(
        '<turn_context timestamp="2026-12-29T18:59:00Z" day="Tuesday" />\nHello world',
      );
      // Empty string HumanMessage gets tag alone
      expect(seenMessages[2].content).toBe(
        '<turn_context timestamp="2026-12-29T18:59:00Z" day="Tuesday" />',
      );
      // Array HumanMessage gets appended text block (preserving existing block indices)
      expect(seenMessages[3].content).toEqual([
        { type: "text", text: "Block content" },
        {
          type: "text",
          text: '<turn_context timestamp="2026-12-29T10:59:00-08:00" day="Tuesday" />',
        },
      ]);

      // Originals in state were NOT mutated
      expect(humanStr.content).toBe("Hello world");
      expect(humanEmpty.content).toBe("");
      expect(humanArr.content).toEqual([
        { type: "text", text: "Block content" },
      ]);

      // Returned AIMessage is stamped
      expect(getMessageTimestamp(response)).toBe("2026-12-29T19:00:00.000Z");
      expect(response.content).toBe("Model reply");
    });

    it("skips rendering turn_context on synthetic read_file_media_result HumanMessages", async () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T19:00:00Z"),
      });
      const wrapModelCall = getHook<
        (
          req: { messages: BaseMessage[] },
          handler: (req: { messages: BaseMessage[] }) => Promise<AIMessage>,
        ) => Promise<AIMessage>
      >(mw, "wrapModelCall");

      const mediaMsg = new HumanMessage({
        content: [{ type: "image", mimeType: "image/png", data: "abc" }],
        additional_kwargs: { read_file_media_result: true },
      });
      (mediaMsg as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:00Z";

      let seenMessages: BaseMessage[] = [];
      await wrapModelCall({ messages: [mediaMsg] }, async (req) => {
        seenMessages = req.messages;
        return new AIMessage("ok");
      });

      expect(seenMessages[0]).toBe(mediaMsg);
      expect(seenMessages[0].content).toEqual([
        { type: "image", mimeType: "image/png", data: "abc" },
      ]);
    });

    it("is idempotent when messages already carry a turn_context tag", async () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T19:00:00Z"),
      });
      const wrapModelCall = getHook<
        (
          req: { messages: BaseMessage[] },
          handler: (req: { messages: BaseMessage[] }) => Promise<AIMessage>,
        ) => Promise<AIMessage>
      >(mw, "wrapModelCall");

      const alreadyStr = new HumanMessage({
        content:
          '<turn_context timestamp="2026-12-29T18:59:00Z" day="Tuesday" />\nHi',
      });
      (alreadyStr as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:00Z";

      const alreadyArr = new HumanMessage({
        content: [
          { type: "text", text: "Hi" },
          {
            type: "text",
            text: '<turn_context timestamp="2026-12-29T18:59:00Z" day="Tuesday" />',
          },
        ],
      });
      (alreadyArr as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:00Z";

      let seenMessages: BaseMessage[] = [];
      await wrapModelCall(
        { messages: [alreadyStr, alreadyArr] },
        async (req) => {
          seenMessages = req.messages;
          return new AIMessage("ok");
        },
      );

      expect(seenMessages[0]).toBe(alreadyStr);
      expect(seenMessages[1]).toBe(alreadyArr);
    });

    it("respects includeInPrompt: false while still stamping AIMessage responses", async () => {
      const mw = createMessageTimestampMiddleware({
        includeInPrompt: false,
        clock: () => new Date("2026-12-29T19:00:00Z"),
      });
      const wrapModelCall = getHook<
        (
          req: { messages: BaseMessage[] },
          handler: (req: { messages: BaseMessage[] }) => Promise<AIMessage>,
        ) => Promise<AIMessage>
      >(mw, "wrapModelCall");

      const human = new HumanMessage("Hello");
      (human as HumanMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:59:00Z";

      let seenMessages: BaseMessage[] = [];
      const response = await wrapModelCall(
        { messages: [human] },
        async (req) => {
          seenMessages = req.messages;
          return new AIMessage("Reply");
        },
      );

      expect(seenMessages[0]).toBe(human);
      expect(seenMessages[0].content).toBe("Hello");
      expect(getMessageTimestamp(response)).toBe("2026-12-29T19:00:00.000Z");
    });

    it("preserves existing AIMessage timestamp and supports AIMessageChunk responses", async () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T19:00:00Z"),
      });
      const wrapModelCall = getHook<
        (
          req: { messages: BaseMessage[] },
          handler: (req: { messages: BaseMessage[] }) => Promise<AIMessage>,
        ) => Promise<AIMessage>
      >(mw, "wrapModelCall");

      const existing = new AIMessage("already stamped");
      (existing as AIMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:00:00Z";
      const res1 = await wrapModelCall({ messages: [] }, async () => existing);
      expect(res1).toBe(existing);
      expect(getMessageTimestamp(res1)).toBe("2026-12-29T18:00:00Z");

      const chunk = new AIMessageChunk({ content: "chunked", id: "chunk-1" });
      const res2 = await wrapModelCall({ messages: [] }, async () => chunk);
      expect(getMessageTimestamp(res2)).toBe("2026-12-29T19:00:00.000Z");
      expect(res2.id).toBe("chunk-1");
    });
  });

  describe("wrapToolCall", () => {
    it("stamps returned ToolMessage and preserves existing timestamp", async () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T19:01:00Z"),
      });
      const wrapToolCall = getHook<
        (
          req: unknown,
          handler: (req: unknown) => Promise<ToolMessage | Command>,
        ) => Promise<ToolMessage | Command>
      >(mw, "wrapToolCall");

      const unstamped = new ToolMessage({
        content: "tool result",
        tool_call_id: "call_1",
        name: "echo",
      });
      const stamped = (await wrapToolCall(
        {},
        async () => unstamped,
      )) as ToolMessage;
      expect(stamped).not.toBe(unstamped);
      expect(getMessageTimestamp(stamped)).toBe("2026-12-29T19:01:00.000Z");
      expect(getMessageTimestamp(unstamped)).toBeUndefined();
      expect(stamped.tool_call_id).toBe("call_1");
      expect(stamped.name).toBe("echo");

      const preStamped = new ToolMessage({
        content: "already",
        tool_call_id: "call_2",
      });
      (preStamped as ToolMessage & { timestamp?: string }).timestamp =
        "2026-12-29T18:00:00Z";
      const preserved = (await wrapToolCall(
        {},
        async () => preStamped,
      )) as ToolMessage;
      expect(preserved).toBe(preStamped);
      expect(getMessageTimestamp(preserved)).toBe("2026-12-29T18:00:00Z");
    });

    it("stamps ToolMessages inside Command updates while preserving pre-stamped messages and other update fields", async () => {
      const mw = createMessageTimestampMiddleware({
        clock: () => new Date("2026-12-29T19:02:00Z"),
      });
      const wrapToolCall = getHook<
        (
          req: unknown,
          handler: (req: unknown) => Promise<ToolMessage | Command>,
        ) => Promise<ToolMessage | Command>
      >(mw, "wrapToolCall");

      const t1 = new ToolMessage({ content: "one", tool_call_id: "c1" });
      const t2 = new ToolMessage({ content: "two", tool_call_id: "c2" });
      (t2 as ToolMessage & { timestamp?: string }).timestamp =
        "2026-12-29T17:00:00Z";
      const cmd = new Command({
        update: {
          extra: "kept",
          messages: [t1, t2],
        },
      });

      const result = await wrapToolCall({}, async () => cmd);
      expect(isCommand(result)).toBe(true);
      if (isCommand(result)) {
        const update = result.update as {
          extra: string;
          messages: ToolMessage[];
        };
        expect(update.extra).toBe("kept");
        expect(getMessageTimestamp(update.messages[0])).toBe(
          "2026-12-29T19:02:00.000Z",
        );
        expect(update.messages[1]).toBe(t2);
        expect(getMessageTimestamp(update.messages[1])).toBe(
          "2026-12-29T17:00:00Z",
        );
      }

      // Single ToolMessage in update.messages is also stamped
      const singleCmd = new Command({
        update: {
          messages: new ToolMessage({ content: "single", tool_call_id: "c3" }),
        },
      });
      const singleResult = await wrapToolCall({}, async () => singleCmd);
      expect(isCommand(singleResult)).toBe(true);
      if (isCommand(singleResult)) {
        const update = singleResult.update as { messages: ToolMessage };
        expect(getMessageTimestamp(update.messages)).toBe(
          "2026-12-29T19:02:00.000Z",
        );
      }
    });
  });

  describe("createDeepAgent integration", () => {
    it("stamps human, AI, and tool messages end-to-end and injects turn_context in model prompt without mutating state", async () => {
      const seenPrompts: BaseMessage[][] = [];
      const echo = tool(({ text }) => `echo:${text}`, {
        name: "echo",
        description: "Echo input",
        schema: z.object({ text: z.string() }),
      });

      const baseModel = fakeModel()
        .respondWithTools([
          { id: "call-1", name: "echo", args: { text: "ping" } },
        ])
        .respond(new AIMessage("All done"));

      const observerMiddleware = createMiddleware({
        name: "PromptObserverMiddleware",
        wrapModelCall: (request, handler) => {
          seenPrompts.push(request.messages);
          return handler(request);
        },
      });

      const agent = createDeepAgent({
        model: baseModel,
        tools: [echo],
        middleware: [observerMiddleware],
      });

      const result = await agent.invoke({
        messages: [new HumanMessage({ content: "Run echo", id: "user-1" })],
      });

      // State messages are stamped cleanly without turn_context tag baked into state
      const humanInState = result.messages.find(HumanMessage.isInstance);
      const aiMessagesInState = result.messages.filter(AIMessage.isInstance);
      const toolInState = result.messages.find(ToolMessage.isInstance);

      expect(humanInState?.content).toBe("Run echo");
      expect(getMessageTimestamp(humanInState!)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      expect(aiMessagesInState.length).toBeGreaterThanOrEqual(2);
      for (const aiMsg of aiMessagesInState) {
        expect(getMessageTimestamp(aiMsg)).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        );
      }
      expect(toolInState?.content).toBe("echo:ping");
      expect(getMessageTimestamp(toolInState!)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );

      // Model prompt received the <turn_context ... /> tag on the HumanMessage
      expect(seenPrompts.length).toBeGreaterThanOrEqual(1);
      const promptHuman = seenPrompts[0].find(HumanMessage.isInstance);
      expect(typeof promptHuman?.content).toBe("string");
      expect(promptHuman?.content as string).toMatch(
        /^<turn_context timestamp="\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z" day="(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)" \/>\nRun echo$/,
      );
    });

    it("runs MessageTimestampMiddleware before custom and prompt-caching middleware on main and subagent stacks", async () => {
      const anthropicModel = new FakeListChatModel({ responses: ["ok"] });
      vi.spyOn(anthropicModel, "getName").mockReturnValue("ChatAnthropic");

      const agent = createDeepAgent({
        model: anthropicModel,
        subagents: [
          {
            name: "worker",
            description: "Worker subagent",
            systemPrompt: "Work.",
          },
        ],
      });

      const graphNodes = (
        agent as unknown as {
          graph?: {
            nodes?: Record<string, { bound?: Record<string, unknown> }>;
          };
        }
      ).graph?.nodes;

      expect(graphNodes).toBeDefined();
      const nodeNames = Object.keys(graphNodes ?? {});
      expect(nodeNames).toContain("MessageTimestampMiddleware.before_model");
      expect(nodeNames).toContain("patchToolCallsMiddleware.before_agent");

      // Verify end-to-end subagent stack includes MessageTimestampMiddleware before custom/cache middleware
      const subagentPrompts: BaseMessage[][] = [];
      const subagentObserver = createMiddleware({
        name: "SubagentPromptObserver",
        wrapModelCall: (request, handler) => {
          subagentPrompts.push(request.messages);
          return handler(request);
        },
      });
      const parentModel = fakeModel()
        .respondWithTools([
          {
            id: "delegate-1",
            name: "task",
            args: { description: "Check clock", subagent_type: "worker" },
          },
        ])
        .respond(new AIMessage("Parent finished"));

      const parent = createDeepAgent({
        model: parentModel,
        subagents: [
          {
            name: "worker",
            description: "Worker subagent",
            systemPrompt: "Work.",
            model: fakeModel().respond(new AIMessage("Worker finished")),
            middleware: [subagentObserver],
          },
        ],
      });

      const parentResult = await parent.invoke({
        messages: [new HumanMessage({ content: "Delegate", id: "p-1" })],
      });

      expect(parentResult.messages.at(-1)?.content).toBe("Parent finished");
      expect(subagentPrompts.length).toBeGreaterThanOrEqual(1);
      const subagentHuman = subagentPrompts[0].find(HumanMessage.isInstance);
      expect(typeof subagentHuman?.content).toBe("string");
      expect(subagentHuman?.content as string).toMatch(
        /^<turn_context timestamp="\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z" day="(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)" \/>\nCheck clock$/,
      );
    });
  });
});
