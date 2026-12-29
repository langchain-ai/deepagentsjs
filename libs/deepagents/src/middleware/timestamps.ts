import {
  createMiddleware,
  /**
   * required for type inference
   */
  type AgentMiddleware as _AgentMiddleware,
} from "langchain";
import { omitPayload } from "@langchain/core/tracers/tracer_langchain";
import {
  AIMessage,
  HumanMessage,
  RemoveMessage,
  ToolMessage,
  type BaseMessage,
  type HumanMessageFields,
  type ToolMessageFields,
} from "@langchain/core/messages";
import { Command, isCommand, REMOVE_ALL_MESSAGES } from "@langchain/langgraph";

/** Options for {@link createMessageTimestampMiddleware}. */
export interface MessageTimestampMiddlewareOptions {
  /**
   * Whether to prepend `<turn_context timestamp="..." day="..." />` tags to
   * timestamped `HumanMessage` copies sent to the model.
   *
   * @default true
   */
  includeInPrompt?: boolean;
  /**
   * Clock function returning the current `Date`. Override in tests for
   * deterministic timestamps.
   *
   * @default () => new Date()
   */
  clock?: () => Date;
}

type TimestampedMessage<T extends BaseMessage = BaseMessage> = T & {
  timestamp?: string;
};

type StructuredResponsePayload = {
  structuredResponse: unknown;
  messages: BaseMessage[];
};

const TURN_CONTEXT_PREFIX = "<turn_context ";

const SYNTHETIC_HUMAN_SOURCES = new Set([
  "read_file_media_result",
  "pinned_skill",
  "summarization",
]);

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?(Z|z|[+-]\d{2}(?::?\d{2})?)?$/;

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function normalizeOffset(rawOffset: string | undefined): string | null {
  if (!rawOffset) {
    return "";
  }
  if (rawOffset === "Z" || rawOffset === "z") {
    return "Z";
  }
  const match = /^([+-])(\d{2})(?::?(\d{2}))?$/.exec(rawOffset);
  if (!match) {
    return null;
  }
  const sign = match[1];
  const offHours = Number(match[2]);
  const offMinutes = match[3] !== undefined ? Number(match[3]) : 0;
  if (offHours > 23 || offMinutes > 59) {
    return null;
  }
  if (match[3] === undefined) {
    return `${sign}${match[2]}:00`;
  }
  return `${sign}${match[2]}:${match[3]}`;
}

/**
 * Read a non-empty `timestamp` string from a message, compatible with both
 * `@langchain/core` versions that declare `BaseMessage.timestamp` and earlier
 * versions where it may only live in `lc_kwargs`.
 */
export function getMessageTimestamp(message: BaseMessage): string | undefined {
  const direct = (message as TimestampedMessage).timestamp;
  if (typeof direct === "string" && direct.length > 0) {
    return direct;
  }
  const fromKwargs = message.lc_kwargs?.timestamp;
  if (typeof fromKwargs === "string" && fromKwargs.length > 0) {
    return fromKwargs;
  }
  return undefined;
}

/**
 * Format an ISO-8601 timestamp string into a deterministic `<turn_context />`
 * tag without subseconds and with the English weekday in the timestamp's own
 * offset (or UTC for `Z`).
 */
export function formatTurnContextTag(timestamp: string): string {
  const match = ISO_TIMESTAMP_RE.exec(timestamp);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    const secondStr = match[6] ?? "00";
    const offset = normalizeOffset(match[7]);

    if (
      offset !== null &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour <= 23 &&
      minute <= 59 &&
      second <= 59
    ) {
      const date = new Date(Date.UTC(year, month - 1, day));
      if (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
      ) {
        const weekday = WEEKDAYS[date.getUTCDay()];
        const formatted = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${secondStr}${offset}`;
        return `<turn_context timestamp="${formatted}" day="${weekday}" />`;
      }
    }
  }

  return `<turn_context timestamp="${escapeXmlAttr(timestamp)}" />`;
}

/**
 * Apply an existing or newly minted `timestamp` to a message instance and its
 * `lc_kwargs` so serialization preserves it across `@langchain/core` versions.
 */
export function applyMessageTimestamp<T extends BaseMessage>(
  target: T,
  timestamp: string | undefined,
): T {
  if (timestamp === undefined) {
    return target;
  }
  (target as TimestampedMessage).timestamp = timestamp;
  if (
    target.lc_kwargs != null &&
    typeof target.lc_kwargs === "object" &&
    !Array.isArray(target.lc_kwargs)
  ) {
    target.lc_kwargs.timestamp = timestamp;
  }
  return target;
}

function isSyntheticHumanMessage(msg: HumanMessage): boolean {
  const kwargs = msg.additional_kwargs;
  if (kwargs?.read_file_media_result === true) {
    return true;
  }
  if (
    typeof kwargs?.lc_source === "string" &&
    SYNTHETIC_HUMAN_SOURCES.has(kwargs.lc_source)
  ) {
    return true;
  }
  if (
    typeof msg.content === "string" &&
    /^<skill\s/.test(msg.content) &&
    msg.content.includes("</skill>")
  ) {
    return true;
  }
  return false;
}

function findLastAIMessageIndex(messages: readonly BaseMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (AIMessage.isInstance(messages[i])) {
      return i;
    }
  }
  return -1;
}

function copyHumanMessage(
  msg: HumanMessage,
  overrides: { content?: HumanMessage["content"]; timestamp?: string },
): HumanMessage {
  const timestamp = overrides.timestamp ?? getMessageTimestamp(msg);
  const fields: HumanMessageFields & { timestamp?: string } = {
    content: overrides.content ?? msg.content,
    ...(msg.id !== undefined ? { id: msg.id } : {}),
    ...(msg.name !== undefined ? { name: msg.name } : {}),
    additional_kwargs: msg.additional_kwargs,
    response_metadata: msg.response_metadata,
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
  return applyMessageTimestamp(new HumanMessage(fields), timestamp);
}

function copyToolMessage(msg: ToolMessage, timestamp: string): ToolMessage {
  const fields: ToolMessageFields & { timestamp?: string } = {
    content: msg.content,
    tool_call_id: msg.tool_call_id,
    ...(msg.id !== undefined ? { id: msg.id } : {}),
    ...(msg.name !== undefined ? { name: msg.name } : {}),
    ...(msg.artifact !== undefined ? { artifact: msg.artifact } : {}),
    ...(msg.status !== undefined ? { status: msg.status } : {}),
    ...(msg.metadata !== undefined ? { metadata: msg.metadata } : {}),
    additional_kwargs: msg.additional_kwargs,
    response_metadata: msg.response_metadata,
    timestamp,
  };
  return applyMessageTimestamp(new ToolMessage(fields), timestamp);
}

function attachTurnContextTag(msg: HumanMessage, tag: string): HumanMessage {
  if (typeof msg.content === "string") {
    if (msg.content.startsWith(TURN_CONTEXT_PREFIX)) {
      return msg;
    }
    const content = msg.content.length > 0 ? `${tag}\n${msg.content}` : tag;
    return copyHumanMessage(msg, { content });
  }

  if (Array.isArray(msg.content)) {
    const last = msg.content.at(-1);
    if (
      last != null &&
      typeof last === "object" &&
      "type" in last &&
      last.type === "text" &&
      "text" in last &&
      typeof last.text === "string" &&
      last.text.startsWith(TURN_CONTEXT_PREFIX)
    ) {
      return msg;
    }
    return copyHumanMessage(msg, {
      content: [...msg.content, { type: "text", text: tag }],
    });
  }

  return msg;
}

function isStructuredResponsePayload(
  value: unknown,
): value is StructuredResponsePayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "structuredResponse" in value &&
    "messages" in value &&
    Array.isArray((value as { messages?: unknown }).messages)
  );
}

function cloneCommandWithMessages(
  cmd: Command,
  update: Record<string, unknown>,
  messages: unknown,
): Command {
  return new Command({
    ...(cmd.graph !== undefined ? { graph: cmd.graph } : {}),
    ...(cmd.goto !== undefined ? { goto: cmd.goto } : {}),
    ...(cmd.resume !== undefined ? { resume: cmd.resume } : {}),
    update: {
      ...update,
      messages,
    },
  });
}

function stampMessagesInCommand(
  cmd: Command,
  matcher: (msg: unknown) => boolean,
  stamper: (msg: BaseMessage, ts: string) => BaseMessage,
  clock: () => Date,
): Command {
  const rawUpdate = cmd.update;
  if (
    rawUpdate == null ||
    typeof rawUpdate !== "object" ||
    Array.isArray(rawUpdate) ||
    !("messages" in rawUpdate)
  ) {
    return cmd;
  }

  const update = rawUpdate as Record<string, unknown>;
  const rawMessages = update.messages;

  if (Array.isArray(rawMessages)) {
    let changed = false;
    let stampValue: string | undefined;
    const updated = rawMessages.map((entry: unknown) => {
      if (
        matcher(entry) &&
        getMessageTimestamp(entry as BaseMessage) === undefined
      ) {
        changed = true;
        stampValue ??= clock().toISOString();
        return stamper(entry as BaseMessage, stampValue);
      }
      return entry;
    });
    return changed ? cloneCommandWithMessages(cmd, update, updated) : cmd;
  }

  if (
    matcher(rawMessages) &&
    getMessageTimestamp(rawMessages as BaseMessage) === undefined
  ) {
    const stamped = stamper(rawMessages as BaseMessage, clock().toISOString());
    return cloneCommandWithMessages(cmd, update, stamped);
  }

  return cmd;
}

function prependMessagesToCommand(
  cmd: Command,
  extra: readonly BaseMessage[],
): Command {
  if (extra.length === 0) {
    return cmd;
  }
  const rawUpdate = cmd.update;
  if (
    rawUpdate == null ||
    typeof rawUpdate !== "object" ||
    Array.isArray(rawUpdate)
  ) {
    return new Command({
      ...(cmd.graph !== undefined ? { graph: cmd.graph } : {}),
      ...(cmd.goto !== undefined ? { goto: cmd.goto } : {}),
      ...(cmd.resume !== undefined ? { resume: cmd.resume } : {}),
      update: { messages: [...extra] },
    });
  }
  const update = rawUpdate as Record<string, unknown>;
  const rawMessages = update.messages;
  const mergedMessages = Array.isArray(rawMessages)
    ? [...extra, ...rawMessages]
    : rawMessages !== undefined
      ? [...extra, rawMessages]
      : [...extra];
  return cloneCommandWithMessages(cmd, update, mergedMessages);
}

/**
 * Create middleware that stamps UTC ISO-8601 timestamps on `HumanMessage`,
 * `AIMessage`, and `ToolMessage` instances and optionally prepends a
 * `<turn_context timestamp="..." day="..." />` tag onto `HumanMessage` copies
 * in the model prompt without mutating state.
 */
export function createMessageTimestampMiddleware(
  options: MessageTimestampMiddlewareOptions = {},
) {
  const includeInPrompt = options.includeInPrompt ?? true;
  const clock = options.clock ?? (() => new Date());

  return createMiddleware({
    name: "MessageTimestampMiddleware",
    tracePolicy: { processInputs: omitPayload },

    beforeModel: (state) => {
      const messages = state.messages;
      if (!messages || messages.length === 0) {
        return undefined;
      }

      const lastAiIndex = findLastAIMessageIndex(messages);
      let stampValue: string | undefined;
      const updatedHumans: HumanMessage[] = [];
      const allMessages: BaseMessage[] = [];
      let missingId = false;

      for (let i = 0; i < messages.length; i += 1) {
        const msg = messages[i];
        if (
          i > lastAiIndex &&
          HumanMessage.isInstance(msg) &&
          !isSyntheticHumanMessage(msg) &&
          getMessageTimestamp(msg) === undefined
        ) {
          stampValue ??= clock().toISOString();
          const stamped = copyHumanMessage(msg, { timestamp: stampValue });
          updatedHumans.push(stamped);
          allMessages.push(stamped);
          if (!msg.id) {
            missingId = true;
          }
        } else {
          allMessages.push(msg);
        }
      }

      if (updatedHumans.length === 0) {
        return undefined;
      }

      if (!missingId) {
        return { messages: updatedHumans };
      }

      return {
        messages: [
          new RemoveMessage({ id: REMOVE_ALL_MESSAGES }),
          ...allMessages,
        ],
      };
    },

    wrapModelCall: async (request, handler) => {
      let modifiedRequest = request;
      const persistableStampedHumans: HumanMessage[] = [];

      if (request.messages && request.messages.length > 0) {
        const lastAiIndex = findLastAIMessageIndex(request.messages);
        const stateMessages = (
          request as { state?: { messages?: BaseMessage[] } }
        ).state?.messages;
        const stateMessageIds = new Set<string>();
        if (Array.isArray(stateMessages)) {
          for (const stateMsg of stateMessages) {
            if (typeof stateMsg?.id === "string") {
              stateMessageIds.add(stateMsg.id);
            }
          }
        }

        let changed = false;
        let stampValue: string | undefined;
        const renderedMessages = request.messages.map((msg, index) => {
          if (!HumanMessage.isInstance(msg)) {
            return msg;
          }
          if (isSyntheticHumanMessage(msg)) {
            return msg;
          }
          let ts = getMessageTimestamp(msg);
          let workingMsg = msg;
          if (ts === undefined && index > lastAiIndex) {
            stampValue ??= clock().toISOString();
            ts = stampValue;
            workingMsg = copyHumanMessage(msg, { timestamp: ts });
            changed = true;
            if (
              typeof workingMsg.id === "string" &&
              stateMessageIds.has(workingMsg.id)
            ) {
              persistableStampedHumans.push(workingMsg);
            }
          }
          if (!includeInPrompt || ts === undefined) {
            return workingMsg;
          }
          const rendered = attachTurnContextTag(
            workingMsg,
            formatTurnContextTag(ts),
          );
          if (rendered !== msg) {
            changed = true;
          }
          return rendered;
        });

        if (changed) {
          modifiedRequest = {
            ...request,
            messages: renderedMessages,
          };
        }
      }

      const response = await handler(modifiedRequest);

      if (AIMessage.isInstance(response)) {
        const stampedResponse =
          getMessageTimestamp(response) === undefined
            ? applyMessageTimestamp(response, clock().toISOString())
            : response;
        if (persistableStampedHumans.length > 0) {
          return new Command({
            update: { messages: persistableStampedHumans },
          }) as unknown as AIMessage;
        }
        return stampedResponse;
      }

      const rawResponse: unknown = response;

      if (isCommand(rawResponse)) {
        const stampedCmd = stampMessagesInCommand(
          rawResponse,
          (entry) => AIMessage.isInstance(entry),
          (msg, ts) => applyMessageTimestamp(msg, ts),
          clock,
        );
        return (persistableStampedHumans.length > 0
          ? prependMessagesToCommand(stampedCmd, persistableStampedHumans)
          : stampedCmd) as unknown as AIMessage;
      }

      if (isStructuredResponsePayload(rawResponse)) {
        let changed = false;
        let stampValue: string | undefined;
        const stampedMessages = rawResponse.messages.map((msg) => {
          if (
            AIMessage.isInstance(msg) &&
            getMessageTimestamp(msg) === undefined
          ) {
            changed = true;
            stampValue ??= clock().toISOString();
            return applyMessageTimestamp(msg, stampValue);
          }
          return msg;
        });
        if (changed || persistableStampedHumans.length > 0) {
          return {
            ...rawResponse,
            messages: [...persistableStampedHumans, ...stampedMessages],
          } as unknown as AIMessage;
        }
      }

      return response;
    },

    wrapToolCall: async (request, handler) => {
      const result = await handler(request);

      if (ToolMessage.isInstance(result)) {
        if (getMessageTimestamp(result) === undefined) {
          return copyToolMessage(result, clock().toISOString());
        }
        return result;
      }

      if (isCommand(result)) {
        return stampMessagesInCommand(
          result,
          (entry) => ToolMessage.isInstance(entry),
          (msg, ts) => copyToolMessage(msg as ToolMessage, ts),
          clock,
        );
      }

      return result;
    },
  });
}
