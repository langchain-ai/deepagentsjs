/**
 * Middleware for providing filesystem tools to an agent.
 *
 * Provides ls, read_file, write_file, edit_file, delete, glob, and grep tools with support for:
 * - Pluggable backends (StateBackend, StoreBackend, FilesystemBackend, CompositeBackend)
 * - Tool result eviction for large outputs
 */

import {
  context,
  createMiddleware,
  tool,
  AIMessage,
  HumanMessage,
  ToolMessage,
  type AgentMiddleware as _AgentMiddleware,
  type ToolRuntime,
  type ToolCallRequest,
} from "langchain";
import { omitPayload } from "@langchain/core/tracers/tracer_langchain";
import type { BaseMessage } from "@langchain/core/messages";
import { ContextOverflowError } from "@langchain/core/errors";
import {
  Command,
  isCommand,
  StateSchema,
  ReducedValue,
} from "@langchain/langgraph";
import { z } from "zod/v4";
import type {
  AnyBackendProtocol,
  BackendFactory,
  BackendProtocolV2,
  BackendRuntime,
  DeleteResult,
  EditResult,
  FileData,
  LsResult,
  ReadRawResult,
  ReadResult,
  WriteResult,
} from "../backends/protocol.js";
import { isSandboxBackend, resolveBackend } from "../backends/protocol.js";
import { StateBackend } from "../backends/state.js";
import {
  BlobCache,
  hydrateMessages,
  offloadHumanMessages,
  offloadToolResult,
  withoutBlobRefs,
} from "./blobOffload.js";
import {
  sanitizeToolCallId,
  EMPTY_CONTENT_WARNING,
  formatContentWithLineNumbers,
  formatSourceBlock,
  formatGrepMatches,
  truncateIfTooLong,
  getMimeType,
  isTextMimeType,
  normalizeReadPagination,
  fileDataToString,
  isFileDataBinary,
  performMultiStringReplacement,
  type StringReplacement,
} from "../backends/utils.js";
import { MULTIMODAL_BLOCK_TYPES } from "./unsupportedContent.js";

/**
 * Normalizes tool input so that models sending `path` instead of `file_path`
 * still work. If the input has `path` but not `file_path`, copies `path` into
 * `file_path`. This makes the filesystem tools resilient to parameter-name
 * variations across models of different capability levels.
 */
function normalizeFilePathInput(input: unknown): unknown {
  if (
    typeof input === "object" &&
    input !== null &&
    "path" in input &&
    !("file_path" in input)
  ) {
    const { path, ...rest } = input as Record<string, unknown>;
    return { ...rest, file_path: path };
  }
  return input;
}

function fileMutationPath(
  call: ToolCallRequest["toolCall"],
): string | undefined {
  if (!["write_file", "edit_file", "delete"].includes(call.name)) return;
  const input = normalizeFilePathInput(call.args) as
    | { file_path?: unknown }
    | undefined;
  if (typeof input?.file_path !== "string") return;
  try {
    return validatePath(input.file_path);
  } catch {
    return;
  }
}

function parallelFileMutationError(
  request: ToolCallRequest,
): ToolMessage | undefined {
  const { toolCall, state } = request;
  const path = fileMutationPath(toolCall);
  if (!path || !toolCall.id) return;
  const turn = state.messages?.findLast((message) =>
    AIMessage.isInstance(message),
  );
  for (const sibling of turn?.tool_calls ?? []) {
    if (sibling.id === toolCall.id) return;
    if (fileMutationPath(sibling) === path) {
      return new ToolMessage({
        content:
          "Error: parallel file mutations to the same path are not allowed.",
        tool_call_id: toolCall.id,
        name: toolCall.name,
        status: "error",
      });
    }
  }
  return;
}

/**
 * Import langchain for type inference
 */
import type * as _langchain from "langchain";

/**
 * Tools that should be excluded from the large result eviction logic.
 *
 * This array contains tools that should NOT have their results evicted to the filesystem
 * when they exceed token limits. Tools are excluded for different reasons:
 *
 * 1. Tools with built-in truncation (ls, glob, grep):
 *    These tools truncate their own output when it becomes too large. When these tools
 *    produce truncated output due to many matches, it typically indicates the query
 *    needs refinement rather than full result preservation. In such cases, the truncated
 *    matches are potentially more like noise and the LLM should be prompted to narrow
 *    its search criteria instead.
 *
 * 2. Tools with problematic truncation behavior (read_file):
 *    read_file is tricky to handle as the failure mode here is single long lines
 *    (e.g., imagine a jsonl file with very long payloads on each line). If we try to
 *    truncate the result of read_file, the agent may then attempt to re-read the
 *    truncated file using read_file again, which won't help.
 *
 * 3. Tools that never exceed limits (edit_file, write_file, delete):
 *    These tools return minimal confirmation messages and are never expected to produce
 *    output large enough to exceed token limits, so checking them would be unnecessary.
 */
/**
 * All tool names registered by FilesystemMiddleware.
 * This is the single source of truth — used by createDeepAgent to detect
 * collisions with user-supplied tools at construction time.
 */
export const FILESYSTEM_TOOL_NAMES = [
  "ls",
  "read_file",
  "write_file",
  "edit_file",
  "delete",
  "glob",
  "grep",
  "execute",
] as const;

/**
 * Built-in filesystem tool names accepted by
 * {@link createFilesystemMiddleware}'s `tools` allowlist.
 */
export type FsToolName = (typeof FILESYSTEM_TOOL_NAMES)[number];

export const TOOLS_EXCLUDED_FROM_EVICTION = FILESYSTEM_TOOL_NAMES.filter(
  (name) => name !== "execute",
);

/**
 * Approximate number of characters per token for truncation calculations.
 * Using 4 chars per token as a conservative approximation (actual ratio varies by content)
 * This errs on the high side to avoid premature eviction of content that might fit.
 */
export const NUM_CHARS_PER_TOKEN = 4;

/**
 * Default values for read_file tool pagination (in lines).
 */
export const DEFAULT_READ_LINE_OFFSET = 0;
export const DEFAULT_READ_LINE_LIMIT = 1000;

/**
 * Maximum size for binary (non-text) files read via read_file, in bytes.
 * Base64-encoded content is ~33% larger, so 10MB raw ≈ 13.3MB in context.
 * This keeps inline multimodal payloads within all major provider limits.
 */
export const MAX_BINARY_READ_SIZE_BYTES = 10 * 1024 * 1024;

/**
 * Template for truncation message in read_file.
 * {file_path} will be filled in at runtime.
 */
const READ_FILE_TRUNCATION_MSG = `

[Output was truncated due to size limits. The file content is very large. Consider reformatting the file to make it easier to navigate. For example, if this is JSON, use execute(command='jq . {file_path}') to pretty-print it with line breaks. For other formats, you can use appropriate formatting tools to split long lines.]`;

/**
 * Describe the window a read returned, as status header fields.
 *
 * Backends own source-level pagination because only they know how much of the
 * file was read. The middleware owns presentation: it renders the source
 * unmodified and turns optional metadata into a terse header. Keeping the
 * fields optional preserves compatibility with custom backends that predate
 * this contract — `prepareReadWindow` derives a range for those instead.
 *
 * Returns the `lines A-B[ of T]` field, followed by `next offset N` when the
 * window stopped short of the end of the file.
 */
function describeReadWindow(readResult: ReadResult): string[] {
  const { startLine, endLine, nextOffset, totalLines } = readResult;
  if (
    startLine === undefined ||
    endLine === undefined ||
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    (totalLines !== undefined &&
      (!Number.isSafeInteger(totalLines) || totalLines < endLine))
  ) {
    return [];
  }

  let span = `lines ${startLine}-${endLine}`;
  if (totalLines !== undefined) {
    span += ` of ${totalLines}`;
  }
  const fields = [span];
  if (
    nextOffset !== undefined &&
    (totalLines === undefined || endLine < totalLines)
  ) {
    fields.push(`next offset ${nextOffset}`);
  }
  return fields;
}

/** Render the status header that sits above a text `read_file` result. */
function readHeader(fields: readonly string[]): string {
  return `@@ ${fields.join(" | ")} @@`;
}

/** Notice disclosing that a negative `offset` was reinterpreted as the start of the file, or `undefined` for a non-negative offset. */
function clampedOffsetNotice(offset: number): string | undefined {
  if (offset >= 0) {
    return undefined;
  }
  return `[Requested offset ${offset} is before the start of the file; read from line 1 instead.]`;
}

/**
 * Compose a read result from its notices, status header, and source body.
 *
 * Notices sit above the header, so every line below it is unmodified file
 * content and consumers (including `stripLineNumbers` in the quickjs
 * provider) can tell the two apart by position.
 */
function assembleRead(
  body: string,
  options: { fields: readonly string[]; notices?: readonly string[] },
): string {
  const { fields, notices = [] } = options;
  return [...notices, readHeader(fields), body].join("\n");
}

/** Derives a header range from `offset` when the backend left `startLine`/`endLine` unset. */
function prepareReadWindow(
  readResult: ReadResult,
  content: string,
  offset: number,
): { readResult: ReadResult; body: string } {
  const body = formatSourceBlock(content);
  if (readResult.startLine !== undefined && readResult.endLine !== undefined) {
    return { readResult, body };
  }

  // normalizeReadPagination already clamped `offset` to >= 0, so this stays 1-indexed.
  const startLine = offset + 1;
  const endLine = startLine + body.split("\n").length - 1;
  return { readResult: { ...readResult, startLine, endLine }, body };
}

/**
 * Assemble a read cut inside a single source line too long to fit.
 *
 * No offset reaches the remainder of such a line, so the header reports how
 * much of it is shown in place of a resume point.
 */
function midlineTruncatedRead(
  body: string,
  readResult: ReadResult,
  threshold: number,
  notices: readonly string[],
): string {
  const newlineIdx = body.indexOf("\n");
  const oversized = newlineIdx === -1 ? body.length : newlineIdx;
  const clipped: ReadResult = {
    totalLines: readResult.totalLines,
    startLine: readResult.startLine,
    endLine: readResult.startLine,
    nextOffset: undefined,
  };

  const fieldsFor = (shown: number) => [
    ...describeReadWindow(clipped),
    "truncated mid-line",
    `${shown} of ${oversized} chars`,
  ];

  // Budget for the widest count it could print; costs 0-2 shown chars, never overshoots.
  const reserved = assembleRead("", {
    fields: fieldsFor(oversized),
    notices,
  }).length;
  const shown = Math.max(0, Math.min(oversized, threshold - reserved));
  return assembleRead(body.slice(0, shown), {
    fields: fieldsFor(shown),
    notices,
  });
}

/**
 * Fit a paginated read into the middleware's output budget without
 * publishing a resume offset that skips content the model did not see.
 *
 * There are two independent forms of limiting:
 *
 * 1. The backend paginates the source file with `offset` and `limit`.
 * 2. The middleware may further shorten that page to fit its token budget.
 *
 * If the backend returned lines 1-100 but the middleware only displayed lines
 * 1-30, forwarding the backend's original `nextOffset: 100` would silently skip
 * lines 31-100 on the next read. This function therefore truncates only after a
 * complete source line and rebuilds the header from the last line actually
 * displayed. If no complete source line fits alongside the truncation
 * message, it falls back to `midlineTruncatedRead`, which reports exactly how
 * much of the oversized line is shown rather than guessing at a resume point.
 */
function truncatePaginatedRead(
  body: string,
  readResult: ReadResult,
  options: {
    filePath: string;
    tokenLimit: number | null;
    notices?: readonly string[];
  },
): string {
  const { filePath, tokenLimit, notices = [] } = options;
  const fields = describeReadWindow(readResult);
  const result = assembleRead(body, { fields, notices });
  if (!tokenLimit || result.length < NUM_CHARS_PER_TOKEN * tokenLimit) {
    return result;
  }

  const truncationMsg = READ_FILE_TRUNCATION_MSG.replace(
    "{file_path}",
    filePath,
  ).trim();
  const threshold = NUM_CHARS_PER_TOKEN * tokenLimit;

  if (readResult.startLine !== undefined && readResult.endLine !== undefined) {
    // One boundary per source line, so a cut never lands mid-line and understates what the header claims to show.
    const rows = body.split("\n");
    let position = 0;
    const boundaries: Array<{ endOffset: number; endLine: number }> = [];
    for (let index = 0; index < rows.length; index += 1) {
      const sourceLine = readResult.startLine + index;
      if (sourceLine > readResult.endLine) break;
      position += rows[index].length;
      boundaries.push({ endOffset: position, endLine: sourceLine });
      position += 1; // Inter-row newline.
    }

    // Only advertise whole lines; the 0-indexed `nextOffset` after a 1-indexed `endLine` is numerically just `endLine`.
    for (let index = boundaries.length - 1; index >= 0; index -= 1) {
      const { endOffset, endLine } = boundaries[index];
      const adjustedResult: ReadResult = {
        totalLines: readResult.totalLines,
        startLine: readResult.startLine,
        endLine,
        nextOffset: endLine,
      };
      const candidate = assembleRead(body.slice(0, endOffset), {
        fields: [
          ...describeReadWindow(adjustedResult),
          "truncated due to size",
        ],
        notices: [...notices, truncationMsg],
      });
      if (candidate.length <= threshold) {
        return candidate;
      }
    }
  }

  // No complete source line fits, so no offset reaches the remainder.
  return midlineTruncatedRead(body, readResult, threshold, [
    ...notices,
    truncationMsg,
  ]);
}

/**
 * Note appended to grep results that were cut short by the match-count cap.
 */
export const GREP_TRUNCATION_NOTE =
  "Note: the search stopped early because it hit the maximum match count. " +
  "The matches above are valid but incomplete. Narrow the search (a more " +
  "specific pattern or a narrower path), or raise max_count, to see the rest.";

/**
 * Appended to grep results when `ignore_case` was requested but the backend
 * doesn't support it.
 */
export const GREP_CASE_SENSITIVE_NOTE =
  "Note: this backend doesn't support ignore_case, so the search was " +
  "case-sensitive. Retry with other capitalizations of the pattern.";

/**
 * Characters of a grep line shown to the model. Longer lines (minified JSON,
 * offloaded tool results) show a window around the match instead, so one hit
 * can't return the whole line.
 */
export const GREP_LINE_CHAR_LIMIT = 2000;

/**
 * Clip `text` to a `GREP_LINE_CHAR_LIMIT` window centered on `pattern`
 * (matched case-insensitively when `ignoreCase` is set), falling back to the
 * head of the line when `pattern` isn't found in it.
 */
function clipGrepLine(
  text: string,
  pattern: string,
  ignoreCase: boolean = false,
): string {
  if (text.length <= GREP_LINE_CHAR_LIMIT) return text;
  const index = ignoreCase
    ? text.toLowerCase().indexOf(pattern.toLowerCase())
    : text.indexOf(pattern);
  const center = Math.max(index, 0) + Math.floor(pattern.length / 2);
  const start = Math.min(
    Math.max(center - GREP_LINE_CHAR_LIMIT / 2, 0),
    text.length - GREP_LINE_CHAR_LIMIT,
  );
  const end = start + GREP_LINE_CHAR_LIMIT;
  const before = start > 0 ? `[${start} chars clipped] ` : "";
  const after =
    end < text.length ? ` [${text.length - end} chars clipped]` : "";
  return `${before}${text.slice(start, end)}${after}`;
}

/**
 * Default cap on the number of matches the grep tool returns.
 * Set to null to disable the cap.
 */
export const DEFAULT_GREP_MAX_COUNT = 1000;

/** Path prefix offloaded binary content blobs are written under. */
const BLOBS_PREFIX = "/blobs";

/**
 * Message template for evicted tool results.
 */
const TOO_LARGE_TOOL_MSG = context`
  Tool result too large, the result of this tool call {tool_call_id} was saved in the filesystem at this path: {file_path}
  You can read the result from the filesystem by using the read_file tool, but make sure to only read part of the result at a time.
  You can do this by specifying an offset and limit in the read_file tool call.
  For example, to read the first ${DEFAULT_READ_LINE_LIMIT} lines, you can use the read_file tool with offset=0 and limit=${DEFAULT_READ_LINE_LIMIT}.

  Here is a preview showing the head and tail of the result (lines of the form
  ... [N lines truncated] ...
  indicate omitted lines in the middle of the content):

  {content_sample}
`;

/**
 * Message template for evicted HumanMessages.
 */
const TOO_LARGE_HUMAN_MSG = `Message content too large and was saved to the filesystem at: {file_path}

You can read the full content using the read_file tool with pagination (offset and limit parameters).

Here is a preview showing the head and tail of the content:

{content_sample}`;

/**
 * Extract text content from a message.
 *
 * For string content, returns it directly. For array content (mixed block types
 * like text + image), joins all text blocks. Returns empty string if no text found.
 */
function extractTextFromMessage(message: {
  content: string | Array<Record<string, unknown>>;
}): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  if (Array.isArray(message.content)) {
    return message.content
      .filter(
        (block) => block.type === "text" && typeof block.text === "string",
      )
      .map((block) => block.text as string)
      .join("\n");
  }
  return String(message.content);
}

/**
 * Whether a content block is an image. Tool-result eviction skips images when
 * sizing a result and keeps them when evicting it: base64 length says little
 * about what a provider charges for an image.
 */
function isImageBlock(block: unknown): boolean {
  return (
    typeof block === "object" &&
    block !== null &&
    "type" in block &&
    (block.type === "image" || block.type === "image_url")
  );
}

function stringifyToolContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((block) => !isImageBlock(block))
      .map((block) => {
        if (
          typeof block === "object" &&
          block !== null &&
          "type" in block &&
          block.type === "text" &&
          "text" in block &&
          typeof block.text === "string"
        ) {
          return block.text;
        }
        return JSON.stringify(block);
      })
      .join("\n");
  }
  return String(content);
}

/**
 * Build replacement content for an evicted message, preserving the blocks `keep` selects.
 *
 * For plain string content, returns the replacement text directly. For list content
 * with mixed block types (e.g., text + image), replaces the other blocks with a single
 * text block containing the replacement text while keeping the selected blocks intact.
 * By default every non-text block is kept.
 */
function buildEvictedContent(
  message: BaseMessage,
  replacementText: string,
  keep: (block: { type: string }) => boolean = (block) => block.type !== "text",
): BaseMessage["content"] {
  if (typeof message.content === "string") {
    return replacementText;
  }
  if (Array.isArray(message.content)) {
    const keptBlocks = message.content.filter(
      (block) => typeof block === "object" && block !== null && keep(block),
    );
    if (keptBlocks.length === 0) {
      return replacementText;
    }
    return [{ type: "text", text: replacementText }, ...keptBlocks];
  }
  return replacementText;
}

/**
 * Build a truncated HumanMessage for the model request.
 *
 * Computes a preview from the full content still in state and returns a
 * lightweight replacement the model will see. Pure string computation — no
 * backend I/O.
 */
function buildTruncatedHumanMessage(
  message: HumanMessage,
  filePath: string,
): HumanMessage {
  const contentStr = extractTextFromMessage(message);
  const contentSample = createContentPreview(contentStr);
  const replacementText = TOO_LARGE_HUMAN_MSG.replace(
    "{file_path}",
    filePath,
  ).replace("{content_sample}", contentSample);
  const evictedContent = buildEvictedContent(message, replacementText);
  return new HumanMessage({
    content: evictedContent,
    id: message.id,
    additional_kwargs: { ...message.additional_kwargs },
    response_metadata: { ...message.response_metadata },
  });
}

/**
 * Create a preview of content showing head and tail with truncation marker.
 *
 * @param contentStr - The full content string to preview.
 * @param headLines - Number of lines to show from the start (default: 5).
 * @param tailLines - Number of lines to show from the end (default: 5).
 * @returns Formatted preview string with line numbers.
 */
export function createContentPreview(
  contentStr: string,
  headLines: number = 5,
  tailLines: number = 5,
): string {
  const lines = contentStr.split("\n");

  if (lines.length <= headLines + tailLines) {
    // If file is small enough, show all lines
    const previewLines = lines.map((line) => line.substring(0, 1000));
    return formatContentWithLineNumbers(previewLines, 1);
  }

  // Show head and tail with truncation marker
  const head = lines.slice(0, headLines).map((line) => line.substring(0, 1000));
  const tail = lines.slice(-tailLines).map((line) => line.substring(0, 1000));

  const headSample = formatContentWithLineNumbers(head, 1);
  const truncationNotice = `\n... [${lines.length - headLines - tailLines} lines truncated] ...\n`;
  const tailSample = formatContentWithLineNumbers(
    tail,
    lines.length - tailLines + 1,
  );

  return headSample + truncationNotice + tailSample;
}

/**
 * required for type inference
 */
import type * as _zodTypes from "@langchain/core/utils/types";
import type * as _zodMeta from "@langchain/langgraph/zod";
import type * as _messages from "@langchain/core/messages";
import {
  FilesystemOperation,
  FilesystemPermission,
} from "../permissions/types.js";
import {
  decidePathAccess,
  globMatch,
  validatePath,
  validatePermissionPaths,
} from "../permissions/enforce.js";
import { CompositeBackend } from "../backends/composite.js";
import { getRealpath } from "../backends/realpath.js";
import { getPin } from "../backends/pin.js";

/**
 * Zod schema for legacy FileDataV1 (content as line array).
 */
export const FileDataV1Schema = z.object({
  content: z.array(z.string()),
  created_at: z.string(),
  modified_at: z.string(),
});

/**
 * Zod schema for FileDataV2 (content as string for text or Uint8Array for binary).
 */
export const FileDataV2Schema = z.object({
  content: z.union([z.string(), z.instanceof(Uint8Array)]),
  mimeType: z.string(),
  encoding: z.enum(["utf-8", "base64"]).optional(),
  created_at: z.string(),
  modified_at: z.string(),
});

/**
 * Zod v3 schema for FileData (re-export from backends)
 */
export const FileDataSchema = z.union([FileDataV1Schema, FileDataV2Schema]);

/**
 * Type for the files state record.
 */
export type FilesRecord = Record<string, FileData>;

/**
 * Type for file updates, where null indicates deletion.
 */
export type FilesRecordUpdate = Record<string, FileData | null>;

/**
 * Reducer for files state that merges file updates with support for deletions.
 * When a file value is null, the file is deleted from state.
 * When a file value is non-null, it is added or updated in state.
 *
 * This reducer enables concurrent updates from parallel subagents by properly
 * merging their file changes instead of requiring LastValue semantics.
 *
 * @param current - The current files record (from state)
 * @param update - The new files record (from a subagent update), with null values for deletions
 * @returns Merged files record with deletions applied
 */
export function fileDataReducer(
  current: FilesRecord | undefined,
  update: FilesRecordUpdate | undefined,
): FilesRecord {
  // If no update, return current (or empty object)
  if (update === undefined) {
    return current || {};
  }

  // If no current, filter out null values from update
  if (current === undefined) {
    const result: FilesRecord = {};
    for (const [key, value] of Object.entries(update)) {
      if (value !== null) {
        result[key] = value;
      }
    }
    return result;
  }

  // Merge: apply updates and deletions
  const result = { ...current };
  for (const [key, value] of Object.entries(update)) {
    if (value === null) {
      delete result[key];
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Shared filesystem state schema.
 * Defined at module level to ensure the same object identity is used across all agents,
 * preventing "Channel already exists with different type" errors when multiple agents
 * use createFilesystemMiddleware.
 *
 * Uses ReducedValue for files to allow concurrent updates from parallel subagents.
 */
const FilesystemStateSchema = new StateSchema({
  files: new ReducedValue(
    z.record(z.string(), FileDataSchema).default(() => ({})),
    {
      inputSchema: z.record(z.string(), FileDataSchema.nullable()).optional(),
      reducer: fileDataReducer,
    },
  ),
});

/** Extract a message string from an unknown thrown value without `instanceof`. */
function getErrorMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return String(error);
}

/**
 * Resolve `canonical` through the backend's realpath hook, when it has one, and
 * re-validate the result so it is canonical for rule matching. Returns
 * `canonical` unchanged for backends without path aliasing.
 */
async function resolveRealPath(
  backend: BackendProtocolV2,
  canonical: string,
): Promise<string> {
  const realpath = getRealpath(backend);
  return realpath ? validatePath(await realpath(canonical)) : canonical;
}

/**
 * Check whether `path` is permitted under `rules` for `operation`.
 *
 * Returns the canonical path, the `target` to hand the backend for a
 * single-file operation, or an error string to surface to the model. The
 * decision covers every form of the target: the lexical canonical path (dot
 * and empty segments dropped) and, when the backend has a realpath hook, the
 * symlink-resolved path it would actually touch. A deny on either blocks the
 * call.
 *
 * `target` is the path with its parent resolved once and checked, so a
 * symlink swapped after the check cannot redirect the operation.
 *
 * Never throws: an invalid path (non-absolute, or containing `..` or `~`), one
 * the backend cannot resolve, or a denied one is a recoverable tool error, not
 * a fatal run-ending one. With no rules configured, `path` is returned as-is.
 *
 * @internal
 */
async function checkPermission(
  backend: BackendProtocolV2,
  rules: FilesystemPermission[],
  operation: FilesystemOperation,
  path: string,
): Promise<
  { path: string; target: string; error?: undefined } | { error: string }
> {
  if (rules.length === 0) {
    return { path, target: path };
  }

  let canonical: string;
  let target: string;
  let real: string;
  try {
    canonical = validatePath(path);
    if (decidePathAccess(rules, operation, canonical) === "deny") {
      return {
        error: `Error: permission denied for ${operation} on ${canonical}`,
      };
    }
    target = await resolveParentRealPath(backend, canonical);
    real = await resolveRealPath(backend, target);
  } catch (error) {
    return { error: `Error: ${getErrorMessage(error)}` };
  }

  if (crossesRoute(backend, canonical, target)) {
    return {
      error: `Error: ${canonical} resolves to ${target}, which is served by a different backend`,
    };
  }

  if (
    real !== canonical &&
    decidePathAccess(rules, operation, real) === "deny"
  ) {
    return {
      error: `Error: permission denied for ${operation} on ${canonical} (resolves to ${real})`,
    };
  }

  return { path: canonical, target };
}

/**
 * Run a single-path `operation` on `target` through the backend's pin hook when
 * rules are configured and the backend has one, so the final decision is made
 * on the directory the operation actually uses. `isDenied` receives the real
 * path. Without a hook, `operation` runs on the path `checkPermission` resolved.
 *
 * Errors raised here, rather than by `operation`, start with `errorPrefix` so
 * they match how the calling tool formats backend errors.
 */
async function runBoundToTarget<T extends { error?: string }>(
  backend: BackendProtocolV2,
  rules: FilesystemPermission[],
  target: string,
  options: { create: boolean; describe: string; errorPrefix: string },
  isDenied: (realPath: string) => boolean,
  operation: () => Promise<T>,
): Promise<T | { error: string }> {
  const pin = rules.length > 0 ? getPin(backend) : undefined;
  if (pin === undefined) {
    return operation();
  }
  const { create, describe, errorPrefix } = options;
  let operationStarted = false;
  try {
    return await pin(
      target,
      { create },
      (realPath) => {
        const real = validatePath(realPath);
        return isDenied(real)
          ? `${errorPrefix}permission denied for ${describe} (resolves to ${real})`
          : undefined;
      },
      () => {
        operationStarted = true;
        return operation();
      },
    );
  } catch (error) {
    if (operationStarted) {
      throw error;
    }
    return {
      error: `${errorPrefix}${describe} failed: ${getErrorMessage(error)}`,
    };
  }
}

/**
 * Run `read` on `path` the way `read_file` reads it under `rules`: after
 * {@link checkPermission}, on the resolved `target`, through the backend's pin
 * hook. Returns `null` if the rules deny the read.
 *
 * @internal
 */
export async function readUnderPermissions<T>(
  backend: BackendProtocolV2,
  rules: FilesystemPermission[],
  path: string,
  read: (target: string) => Promise<T>,
): Promise<T | null> {
  const permission = await checkPermission(backend, rules, "read", path);
  if (permission.error !== undefined) return null;
  const result = await runBoundToTarget<{ value: T; error?: undefined }>(
    backend,
    rules,
    permission.target,
    { create: false, describe: `read on ${permission.path}`, errorPrefix: "" },
    (real) => decidePathAccess(rules, "read", real) === "deny",
    async () => ({ value: await read(permission.target) }),
  );
  return "value" in result ? result.value : null;
}

/**
 * Whether `target` is served by a different `CompositeBackend` route than
 * `requested`. Symlink resolution must not move an operation to another
 * backend.
 */
function crossesRoute(
  backend: BackendProtocolV2,
  requested: string,
  target: string,
): boolean {
  const resolveBackendForPath = (
    backend as {
      resolveBackendForPath?: (path: string) => [BackendProtocolV2, string];
    }
  ).resolveBackendForPath;
  if (typeof resolveBackendForPath !== "function" || requested === target) {
    return false;
  }
  return (
    resolveBackendForPath.call(backend, requested)[0] !==
    resolveBackendForPath.call(backend, target)[0]
  );
}

/**
 * Build an error {@link ToolMessage} for a denied path or a failed backend
 * operation. Returning a bare string would be wrapped as a `status: "success"`
 * message whose content merely starts with "Error:"; marking `status: "error"`
 * reports the failure accurately so callers and the model can distinguish a
 * real failure from a successful result.
 */
function toolError(
  runtime: ToolRuntime,
  toolName: string,
  message: string,
): ToolMessage {
  return new ToolMessage({
    content: message,
    name: toolName,
    tool_call_id: runtime.toolCall?.id as string,
    status: "error",
  });
}

const GLOB_WILDCARD_CHARACTERS = ["*", "?", "{", "["];

function hasGlobMetaCharacter(pattern: string): boolean {
  return GLOB_WILDCARD_CHARACTERS.some((character) =>
    pattern.includes(character),
  );
}

/**
 * Split an absolute POSIX path into its components (excluding the leading "/").
 * `posixParts("/a/b")` -> `["a", "b"]`; `posixParts("/")` -> `[]`.
 */
function posixParts(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/**
 * Whether `child` is `ancestor` or lives (component-wise) beneath it. The root
 * `/` contains everything. `/secret` is NOT relative to `/secrets`.
 */
function isRelativeTo(child: string, ancestor: string): boolean {
  if (ancestor === "/") {
    return true;
  }
  return child === ancestor || child.startsWith(`${ancestor}/`);
}

/**
 * Return the longest leading directory of `pattern` with no wildcards.
 *
 * For a `**` suffix it returns the wildcard-free prefix, and a pattern whose
 * wildcard sits at or near the root falls back to `/`.
 */
function globAnchor(pattern: string): string {
  const safe: string[] = [];
  for (const part of posixParts(pattern)) {
    if (
      GLOB_WILDCARD_CHARACTERS.some((character) => part.includes(character))
    ) {
      break;
    }
    safe.push(part);
  }
  if (safe.length === 0) {
    return "/";
  }
  return `/${safe.join("/")}`;
}

/**
 * Whether the subtree at `callPath` intersects the subtree at `ruleAnchor`.
 * Two subtrees overlap when one is a (component-wise) prefix of the other, or
 * they are equal. The root `/` overlaps everything.
 */
function pathsOverlap(callPath: string, ruleAnchor: string): boolean {
  const a = validatePath(callPath);
  const b = validatePath(ruleAnchor);
  return a === b || isRelativeTo(a, b) || isRelativeTo(b, a);
}

/**
 * Whether a wildcard deny `pattern` overlaps a recursive delete of `target`.
 *
 * Deleting `/work/app/child` when `/work/*` is denied mutates the
 * denied `/work/app`, so it must be blocked, while `/work/*.log` can never
 * match anything under `/work/notes.txt` and stays allowed.
 */
function wildcardDeleteOverlap(
  pattern: string,
  anchor: string,
  target: string,
): boolean {
  // Root anchor ("/**/x"): pattern can match anywhere, block all.
  if (anchor === "/") {
    return true;
  }
  // Target directly matches the glob: block.
  if (globMatch(target, pattern)) {
    return true;
  }
  // Anchor is inside the delete subtree: a recursive delete would remove
  // matching descendants — block.
  if (isRelativeTo(anchor, target)) {
    return true;
  }
  // Target is below the anchor: safe to allow ONLY when the pattern suffix is a
  // single, non-** component (fixed depth) AND no ancestor of the target
  // matches the glob. Directory wildcards ("/work/*/secrets") could match
  // descendants of the target, so fail closed for those.
  if (!isRelativeTo(target, anchor)) {
    return false;
  }
  const anchorParts = posixParts(anchor);
  const patternParts = posixParts(pattern);
  const suffix = patternParts.slice(anchorParts.length);
  if (suffix.length !== 1 || suffix[0].includes("**")) {
    return true;
  }
  // Block when any ancestor of the target (between anchor and target) matches
  // the glob — the target is then inside a denied directory's subtree.
  const targetParts = posixParts(target);
  for (let depth = anchorParts.length; depth < targetParts.length; depth += 1) {
    const ancestor = `/${targetParts.slice(0, depth).join("/")}`;
    if (globMatch(ancestor, pattern)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve delete permission for a confirmed plain file: first matching write
 * rule wins, mirroring `decidePathAccess`'s ordering, but returning the matched
 * deny pattern(s) so the delete tool's error can cite them. An earlier allow
 * rule short-circuits and returns no denials.
 */
function findDeleteDenyPatternsForLeaf(
  rules: readonly FilesystemPermission[],
  target: string,
): string[] {
  for (const rule of rules) {
    if (!rule.operations.includes("write")) {
      continue;
    }
    const matched = rule.paths.filter((pattern) => globMatch(target, pattern));
    if (matched.length === 0) {
      continue;
    }
    return (rule.mode ?? "allow") === "deny" ? matched : [];
  }
  return [];
}

/**
 * Return the deny-write patterns that block deleting `target`.
 *
 * When `hasDescendants` is `true` (the target may be a directory), a recursive
 * delete removes the whole subtree, so any deny-write pattern that could match
 * `target` or anything nested under it blocks the operation regardless of rule
 * order — an earlier allow can't guarantee every descendant is safe. When
 * `hasDescendants` is `false` (a backend-confirmed plain file), the target is
 * resolved exactly like `write_file`/`edit_file`: first matching rule wins.
 *
 * @internal Exported for unit testing the delete permission overlap geometry.
 */
export function findDeleteDenyPatterns(
  rules: readonly FilesystemPermission[],
  target: string,
  hasDescendants: boolean = true,
): string[] {
  const canonicalTarget = validatePath(target);

  if (!hasDescendants) {
    return findDeleteDenyPatternsForLeaf(rules, canonicalTarget);
  }

  const denying: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    if (rule.mode !== "deny" || !rule.operations.includes("write")) {
      continue;
    }
    for (const pattern of rule.paths) {
      if (seen.has(pattern)) {
        continue;
      }
      const anchor = globAnchor(pattern);
      const overlaps = hasGlobMetaCharacter(pattern)
        ? wildcardDeleteOverlap(pattern, anchor, canonicalTarget)
        : // Literal (wildcard-free) pattern: a deny on "/work" blocks deleting
          // "/work/sub" and blocks deleting an ancestor that contains it.
          pathsOverlap(canonicalTarget, anchor);
      if (overlaps) {
        seen.add(pattern);
        denying.push(pattern);
      }
    }
  }
  return denying;
}

/**
 * Whether `delete` should use the conservative recursive permission check.
 *
 * Falls back to the conservative check (returns `true`) when no permission
 * rules are configured, the backend cannot list, or the listing is ambiguous.
 * A non-empty `ls(target)` indicates descendants; a "not a directory"-style
 * error confirms a plain file. An empty, error-free listing is disambiguated
 * via the parent listing's `is_dir` flag.
 */
async function deleteTargetMayHaveDescendants(
  backend: BackendProtocolV2,
  target: string,
  permissionsConfigured: boolean,
): Promise<boolean> {
  if (!permissionsConfigured) {
    return false;
  }
  if (typeof backend.ls !== "function") {
    return true;
  }

  let lsResult: LsResult;
  try {
    lsResult = await backend.ls(target);
  } catch {
    return true;
  }
  if (lsResult.error) {
    return !lsResult.error.includes("not a directory");
  }
  if (lsResult.files && lsResult.files.length > 0) {
    return true;
  }

  // Empty, error-free listing: an exact file and an empty directory look
  // identical on flat/virtual backends. Use the parent listing's is_dir flag
  // for the target, which is consistent across backends.
  const parent = parentPath(target);
  let parentResult: LsResult;
  try {
    parentResult = await backend.ls(parent);
  } catch {
    return true;
  }
  if (parentResult.error) {
    return true;
  }
  const targetNorm = trimTrailingSlashesFs(target);
  const matches = (parentResult.files ?? []).filter(
    (entry) => trimTrailingSlashesFs(entry.path) === targetNorm,
  );
  if (matches.length === 0) {
    return true;
  }
  return matches.some((entry) => entry.is_dir === true);
}

function trimTrailingSlashesFs(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
}

function parentPath(path: string): string {
  const parts = posixParts(path);
  if (parts.length <= 1) {
    return "/";
  }
  return `/${parts.slice(0, -1).join("/")}`;
}

/**
 * Resolve symlinks in the parent of `target`, keeping its leaf as given.
 * Backends refuse to follow (or, for delete, unlink) a symlinked leaf, so this
 * is the path a single-file operation actually touches.
 */
async function resolveParentRealPath(
  backend: BackendProtocolV2,
  target: string,
): Promise<string> {
  const parts = posixParts(target);
  if (parts.length === 0) {
    return resolveRealPath(backend, target);
  }
  const realParent = await resolveRealPath(backend, parentPath(target));
  return validatePath(`${realParent}/${parts[parts.length - 1]}`);
}

function supportsDelete(backend: { delete?: unknown }): backend is {
  delete: (filePath: string) => DeleteResult | Promise<DeleteResult>;
} {
  return typeof backend.delete === "function";
}

/**
 * Filter a list of filesystem entries to those the rules permit.
 *
 * `getPath` extracts the absolute path from each entry. Each entry is checked
 * on its canonical path and, when the backend has a realpath hook, on its
 * symlink-resolved path. Entries whose path is not absolute or cannot be
 * parsed are dropped, as are entries whose path cannot be resolved: a rule
 * cannot be checked against them, so they must not reach the model.
 * Returns the original array unchanged when `rules` is empty.
 *
 * @internal
 */
async function filterByPermissions<T>(
  backend: BackendProtocolV2,
  entries: T[],
  rules: readonly FilesystemPermission[],
  operation: FilesystemOperation,
  getPath: (entry: T) => string,
): Promise<T[]> {
  if (rules.length === 0) {
    return entries;
  }

  const decisions = new Map<string, Promise<boolean>>();
  const isPermitted = async (rawPath: string): Promise<boolean> => {
    let canonical: string;
    try {
      canonical = validatePath(rawPath);
    } catch {
      return false;
    }
    if (decidePathAccess(rules, operation, canonical) === "deny") {
      return false;
    }
    try {
      const real = await resolveRealPath(backend, canonical);
      return decidePathAccess(rules, operation, real) !== "deny";
    } catch {
      return false;
    }
  };

  const permitted = await Promise.all(
    entries.map((entry) => {
      const rawPath = getPath(entry);
      let decision = decisions.get(rawPath);
      if (decision === undefined) {
        decision = isPermitted(rawPath);
        decisions.set(rawPath, decision);
      }
      return decision;
    }),
  );
  return entries.filter((_, index) => permitted[index]);
}

export const LS_TOOL_DESCRIPTION = context`
  Lists all files in a directory.

  This is useful for exploring the filesystem and finding the right file to read or edit.
  You should almost ALWAYS use this tool before using the read_file or edit_file tools.
`;

export const READ_FILE_TOOL_DESCRIPTION = context`
  Reads a file from the filesystem. Assume any path the user provides is valid; reading a missing file returns an error.

  Usage:
  - By default, it reads up to ${DEFAULT_READ_LINE_LIMIT} lines starting from the beginning of the file. Use \`offset\`/\`limit\` to page through large files instead of reading them whole.
  - A status header, \`@@ field | field | ... @@\`, sits above the file content, and every line after it is unmodified file content. When content is truncated, there may be an explanation before the header. Never include the header when editing.
  - Speculatively batch multiple \`read_file\` calls in one response when several files may be useful.
  - An empty file returns a system-reminder warning in place of contents.
  - Large tool results may be offloaded to a file; the tool message gives the path. Read that path here, paging with \`offset\`/\`limit\`.
  - Images (\`.png\`, \`.jpg\`, etc.), audio, video, and PDFs return multimodal content blocks (https://docs.langchain.com/javascript/langchain/messages#multimodal).
  - For images and PDFs, pagination via \`offset\`/\`limit\` is text-only - supply \`file_path\` only.
  - Always read a file before editing it.
`;

export const WRITE_FILE_TOOL_DESCRIPTION = context`
  Writes content to a file. Creates the file if it does not exist; replaces it entirely if it does.

  Usage:
  - Use this tool when you intend to create a new file or replace the whole file. You do not need to read the file first.
  - Prefer to edit existing files (with the edit_file tool) over creating new ones when possible.
`;

export const EDIT_FILE_TOOL_DESCRIPTION = context`
  Performs exact string replacements in files.

  Usage:
  - You must read the file before editing.
  - Preserve the exact source indentation from the read output, and never include the read status header in old_string or new_string.
  - Prefer editing an existing file over creating a new one.
  - To make several changes to one file in a single call, put the first replacement in old_string/new_string and the others in edits. Every old_string is matched against the file as it was before the call, so the replacements must not overlap. They are applied together: if any one fails, the file is left unchanged.
  - Only use emojis if the user explicitly requests it.
`;

export const DELETE_TOOL_DESCRIPTION = context`
  Deletes a file or directory from the filesystem.

  Usage:
  - Permanently removes the file or directory at the given absolute path.
  - Deleting a directory removes it and everything inside it, recursively. Prefer
    deleting a directory in one call over deleting each file individually.
  - This cannot be undone, so only delete paths you are sure are no longer needed.
`;

export const GLOB_TOOL_DESCRIPTION = context`
  Find files matching a glob pattern, returning absolute paths.

  Supports \`*\` (any characters), \`**\` (any directories), \`?\` (single character), e.g. \`**/*.py\`, \`*.txt\`, \`/subdir/**/*.md\`.
`;

const GREP_REGEX_EXECUTE_FALLBACK =
  "\n- If you genuinely need regex, use the execute tool with `rg '<regex>'` instead.";

function getGrepToolDescription(includeExecution: boolean): string {
  const executeFallback = includeExecution ? GREP_REGEX_EXECUTE_FALLBACK : "";
  return context`
    Search for a LITERAL text pattern across files (NOT regex).

    The pattern is matched verbatim: regex metacharacters are ordinary characters, not operators. To match any of several strings, run a separate grep for each; \`grep(pattern="foo|bar")\` searches for the literal text "foo|bar", and \`.*\` or \`\\.\` match those characters literally.${executeFallback}

    Returns matching files or content per \`output_mode\`. Offloaded large tool results live under the artifacts root (\`/large_tool_results/\` by default); grep that directory to search them when you do not know the exact path.
  `;
}

const EXECUTE_SEARCH_GUIDANCE = {
  both: "You MUST avoid using search commands like find and grep. Instead use the grep, glob tools to search. ",
  grep: "You MUST avoid using shell grep for searches. Instead use the grep tool to search text. ",
  glob: "You MUST avoid using shell find for searches. Instead use the glob tool to find files. ",
  none: "",
} as const;

// Only shown to the model when the backend implements SandboxBackendProtocol
// (see `isSandboxBackend`); otherwise `execute` is removed from the tool list.
function getExecuteToolDescription(hasGrep: boolean, hasGlob: boolean): string {
  const searchGuidance = hasGrep
    ? hasGlob
      ? EXECUTE_SEARCH_GUIDANCE.both
      : EXECUTE_SEARCH_GUIDANCE.grep
    : hasGlob
      ? EXECUTE_SEARCH_GUIDANCE.glob
      : EXECUTE_SEARCH_GUIDANCE.none;
  const examples = [
    hasGlob
      ? "- execute(command=\"find . -name '*.py'\") # Use glob tool instead"
      : "",
    hasGrep
      ? "- execute(command=\"grep -r 'pattern' .\") # Use grep tool instead"
      : "",
  ].filter(Boolean);

  return context`
    Executes a shell command in an isolated sandbox and returns combined stdout/stderr with the exit code (truncated if very large).

    Usage:
    - Quote paths containing spaces (e.g. cd "/path/with spaces").
    - Chain commands with ';' or '&&' (use '&&' when a command depends on the previous); do not use newlines except inside quoted strings.
    - Use absolute paths and avoid \`cd\` so the working directory stays stable.
    - ${searchGuidance}Use read_file rather than cat/head/tail.${examples.length ? `\n${examples.join("\n")}` : ""}
  `;
}

/**
 * Create ls tool using backend.
 */
function createLsTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
  },
) {
  const { customDescription, permissions } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);
      const path = input.path || "/";
      const permission = await checkPermission(
        resolvedBackend,
        permissions,
        "read",
        path,
      );
      if (permission.error !== undefined) {
        return toolError(runtime, "ls", permission.error);
      }

      const lsResult = await resolvedBackend.ls(permission.path);

      if (lsResult.error) {
        return `Error listing files: ${lsResult.error}`;
      }

      const infos = await filterByPermissions(
        resolvedBackend,
        lsResult.files ?? [],
        permissions,
        "read",
        (info) => info.path,
      );

      if (infos.length === 0) {
        return `No files found in ${path}`;
      }

      // Format output
      const lines: string[] = [];
      for (const info of infos) {
        if (info.is_dir) {
          lines.push(`${info.path} (directory)`);
        } else {
          const size = info.size ? ` (${info.size} bytes)` : "";
          lines.push(`${info.path}${size}`);
        }
      }

      const result = truncateIfTooLong(lines);

      if (Array.isArray(result)) {
        return result.join("\n");
      }
      return result;
    },
    {
      name: "ls",
      description: customDescription || LS_TOOL_DESCRIPTION,
      schema: z.object({
        path: z
          .string()
          .optional()
          .default("/")
          .describe("Directory path to list (default: /)"),
      }),
    },
  );
}

/**
 * Create read_file tool using backend.
 */
function createReadFileTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    toolTokenLimitBeforeEvict: number | null;
    permissions: FilesystemPermission[];
  },
) {
  const { customDescription, toolTokenLimitBeforeEvict, permissions } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);
      const permission = await checkPermission(
        resolvedBackend,
        permissions,
        "read",
        input.file_path,
      );
      if (permission.error !== undefined) {
        return toolError(runtime, "read_file", permission.error);
      }

      const {
        file_path,
        offset: requestedOffset = DEFAULT_READ_LINE_OFFSET,
        limit: requestedLimit = DEFAULT_READ_LINE_LIMIT,
      } = input;
      const { offset, limit } = normalizeReadPagination(
        requestedOffset,
        requestedLimit,
      );

      const readResult: ReadResult = await runBoundToTarget(
        resolvedBackend,
        permissions,
        permission.target,
        {
          create: false,
          describe: `read on ${permission.path}`,
          errorPrefix: "",
        },
        (real) => decidePathAccess(permissions, "read", real) === "deny",
        async () => resolvedBackend.read(permission.target, offset, limit),
      );
      if (readResult.error) {
        return toolError(runtime, "read_file", `Error: ${readResult.error}`);
      }

      const mimeType = readResult.mimeType ?? getMimeType(file_path);

      if (!isTextMimeType(mimeType)) {
        const binaryContent = readResult.content;
        if (!binaryContent) {
          return toolError(
            runtime,
            "read_file",
            `Error: expected binary content for '${file_path}'`,
          );
        }

        // Content may arrive as:
        // - Uint8Array (direct read)
        // - string (already base64)
        // - plain object with numeric keys (Uint8Array lost through serialization)
        let base64Data: string;
        if (typeof binaryContent === "string") {
          base64Data = binaryContent;
        } else if (ArrayBuffer.isView(binaryContent)) {
          base64Data = Buffer.from(binaryContent).toString("base64");
        } else {
          const values = Object.values(binaryContent as Record<string, number>);
          base64Data = Buffer.from(new Uint8Array(values)).toString("base64");
        }

        const sizeBytes = Math.ceil((base64Data.length * 3) / 4);

        if (sizeBytes > MAX_BINARY_READ_SIZE_BYTES) {
          return toolError(
            runtime,
            "read_file",
            `Error: file too large to read (${Math.round(sizeBytes / (1024 * 1024))}MB exceeds ${MAX_BINARY_READ_SIZE_BYTES / (1024 * 1024)}MB limit for binary files)`,
          );
        }

        if (mimeType.startsWith("image/")) {
          return [{ type: "image", mimeType, data: base64Data }];
        }
        if (mimeType.startsWith("audio/")) {
          return [{ type: "audio", mimeType, data: base64Data }];
        }
        if (mimeType.startsWith("video/")) {
          return [{ type: "video", mimeType, data: base64Data }];
        }
        return [{ type: "file", mimeType, data: base64Data }];
      }

      let content =
        typeof readResult.content === "string" ? readResult.content : "";

      if (content === EMPTY_CONTENT_WARNING) {
        return [{ type: "text", text: content }];
      }

      // Enforce line limit on result (in case backend returns more)
      const lines = content.split("\n");
      let paginationResult = readResult;
      if (lines.length > limit) {
        content = lines.slice(0, limit).join("\n");
        if (
          limit > 0 &&
          readResult.startLine !== undefined &&
          readResult.endLine !== undefined
        ) {
          const endLine = Math.min(
            readResult.startLine + limit - 1,
            readResult.endLine,
            readResult.totalLines ?? Number.POSITIVE_INFINITY,
          );
          paginationResult = {
            ...readResult,
            endLine,
            nextOffset: endLine,
          };
        }
      }

      const { readResult: preparedResult, body } = prepareReadWindow(
        paginationResult,
        content,
        offset,
      );
      const clampNotice = clampedOffsetNotice(requestedOffset);
      const output = truncatePaginatedRead(body, preparedResult, {
        filePath: file_path,
        tokenLimit: toolTokenLimitBeforeEvict,
        notices: clampNotice ? [clampNotice] : [],
      });

      return [{ type: "text", text: output }];
    },
    {
      name: "read_file",
      description: customDescription || READ_FILE_TOOL_DESCRIPTION,
      schema: z.preprocess(
        normalizeFilePathInput,
        z.object({
          file_path: z.string().describe("Absolute path to the file to read"),
          offset: z.coerce
            .number()
            .optional()
            .default(DEFAULT_READ_LINE_OFFSET)
            .describe("Line offset to start reading from (0-indexed)"),
          limit: z.coerce
            .number()
            .optional()
            .default(DEFAULT_READ_LINE_LIMIT)
            .describe("Maximum number of lines to read"),
        }),
      ),
    },
  );
}

/**
 * Create write_file tool using backend.
 */
function createWriteFileTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
  },
) {
  const { customDescription, permissions } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);
      const permission = await checkPermission(
        resolvedBackend,
        permissions,
        "write",
        input.file_path,
      );
      if (permission.error !== undefined) {
        return toolError(runtime, "write_file", permission.error);
      }

      const { file_path, content } = input;
      const result: WriteResult = await runBoundToTarget(
        resolvedBackend,
        permissions,
        permission.target,
        {
          create: true,
          describe: `write on ${permission.path}`,
          errorPrefix: "Error: ",
        },
        (real) => decidePathAccess(permissions, "write", real) === "deny",
        async () => resolvedBackend.write(permission.target, content),
      );

      if (result.error) {
        return toolError(runtime, "write_file", result.error);
      }

      // If filesUpdate is present, return Command to update state
      const message = new ToolMessage({
        content: `Successfully wrote to '${file_path}'`,
        tool_call_id: runtime.toolCall?.id as string,
        name: "write_file",
        metadata: result.metadata,
      });

      if (result.filesUpdate) {
        return new Command({
          update: { files: result.filesUpdate, messages: [message] },
        });
      }

      return message;
    },
    {
      name: "write_file",
      description: customDescription || WRITE_FILE_TOOL_DESCRIPTION,
      schema: z.preprocess(
        normalizeFilePathInput,
        z.object({
          file_path: z
            .string()
            .describe(
              "Absolute path where the file should be written. Must be absolute, not relative.",
            ),
          content: z
            .string()
            .describe(
              "The text content to write to the file. This parameter is required.",
            ),
        }),
      ),
    },
  );
}

/**
 * Create edit_file tool using backend.
 */
function createEditFileTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
  },
) {
  const { customDescription, permissions } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);
      const permission = await checkPermission(
        resolvedBackend,
        permissions,
        "write",
        input.file_path,
      );
      if (permission.error !== undefined) {
        return toolError(runtime, "edit_file", permission.error);
      }

      const {
        file_path,
        old_string,
        new_string,
        replace_all = false,
        edits = [],
      } = input;
      const result: EditResult = await runBoundToTarget(
        resolvedBackend,
        permissions,
        permission.target,
        {
          create: false,
          describe: `write on ${permission.path}`,
          errorPrefix: "Error: ",
        },
        (real) => decidePathAccess(permissions, "write", real) === "deny",
        async () =>
          edits.length === 0
            ? resolvedBackend.edit(
                permission.target,
                old_string,
                new_string,
                replace_all,
              )
            : applyMultipleEdits(resolvedBackend, permission.target, [
                {
                  oldString: old_string,
                  newString: new_string,
                  replaceAll: replace_all,
                },
                ...edits.map((edit) => ({
                  oldString: edit.old_string,
                  newString: edit.new_string,
                  replaceAll: edit.replace_all,
                })),
              ]),
      );

      if (result.error) {
        return toolError(runtime, "edit_file", result.error);
      }

      const message = new ToolMessage({
        content: `Successfully replaced ${result.occurrences} occurrence(s) in '${file_path}'`,
        tool_call_id: runtime.toolCall?.id as string,
        name: "edit_file",
        metadata: result.metadata,
      });

      // If filesUpdate is present, return Command to update state
      if (result.filesUpdate) {
        return new Command({
          update: { files: result.filesUpdate, messages: [message] },
        });
      }

      // External storage (filesUpdate is null)
      return message;
    },
    {
      name: "edit_file",
      description: customDescription || EDIT_FILE_TOOL_DESCRIPTION,
      schema: z.preprocess(
        normalizeFilePathInput,
        z.object({
          file_path: z.string().describe("Absolute path to the file to edit"),
          old_string: z
            .string()
            .describe("String to be replaced (must match exactly)"),
          new_string: z.string().describe("String to replace with"),
          replace_all: z
            .boolean()
            .optional()
            .default(false)
            .describe("Whether to replace all occurrences"),
          edits: z
            .array(
              z.object({
                old_string: z
                  .string()
                  .describe("String to be replaced (must match exactly)"),
                new_string: z.string().describe("String to replace with"),
                replace_all: z
                  .boolean()
                  .optional()
                  .default(false)
                  .describe("Whether to replace all occurrences"),
              }),
            )
            .optional()
            .default([])
            .describe(
              "Additional replacements to apply in the same call, together with old_string/new_string. All replacements are matched against the original file content, must not overlap, and are applied atomically.",
            ),
        }),
      ),
    },
  );
}

/**
 * Apply several replacements to one file atomically.
 *
 * Reads the file once, validates and applies every replacement in memory
 * against the original content (see {@link performMultiStringReplacement}),
 * then writes the result with a single `backend.edit()` call that swaps the
 * whole original content for the new content. Any backend that implements
 * `edit()` therefore supports multi-edits without changes, and a change made
 * to the file between the read and the write is never silently overwritten:
 * the final edit only replaces the exact content that was read.
 */
async function applyMultipleEdits(
  backend: BackendProtocolV2,
  filePath: string,
  replacements: StringReplacement[],
): Promise<EditResult> {
  let readResult: ReadRawResult;
  try {
    readResult = await backend.readRaw(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { error: `Error: File '${filePath}' not found` };
    }
    return {
      error: `Error reading file '${filePath}': ${getErrorMessage(error)}`,
    };
  }
  if (readResult.error || !readResult.data) {
    const reason = readResult.error ?? `File '${filePath}' not found`;
    return { error: reason.startsWith("Error") ? reason : `Error: ${reason}` };
  }
  if (isFileDataBinary(readResult.data)) {
    return { error: `Error: Cannot edit binary file '${filePath}'` };
  }

  const original = fileDataToString(readResult.data);
  const replaced = performMultiStringReplacement(original, replacements);
  if (typeof replaced === "string") {
    return { error: replaced };
  }

  const [updated, occurrences] = replaced;
  if (updated === original) {
    return { path: filePath, filesUpdate: null, occurrences };
  }

  const result = await backend.edit(filePath, original, updated, false);
  if (result.error) {
    // Backends echo `oldString` (here the whole file) in their "not found"
    // errors; replace that with the actual cause.
    const reason = result.error.includes(`'${original}'`)
      ? "the file changed after it was read"
      : result.error;
    return {
      error: `Error: Failed to apply edits to '${filePath}': ${reason}`,
    };
  }
  return { ...result, occurrences };
}

/**
 * Create delete tool using backend.
 */
function createDeleteTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
  },
) {
  const { customDescription, permissions } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      let validatedPath: string;
      try {
        validatedPath = validatePath(input.file_path);
      } catch (error) {
        return toolError(runtime, "delete", `Error: ${getErrorMessage(error)}`);
      }

      const resolvedBackend = await resolveBackend(backend, runtime);

      // A recursive delete removes the target and everything under it, so
      // permission is evaluated as a whole-subtree write. Probe the backend to
      // learn whether the target is a plain file (leaf) or may have
      // descendants; a confirmed leaf is resolved with first-match-wins
      // semantics (an earlier allow beats a later deny), while a possible
      // subtree blocks on any overlapping deny-write pattern regardless of
      // rule order. This drives all delete permission gating — write_file's
      // single-path checkPermission is insufficient for a recursive removal.
      const hasDescendants = await deleteTargetMayHaveDescendants(
        resolvedBackend,
        validatedPath,
        permissions.length > 0,
      );
      const denyingPatterns = findDeleteDenyPatterns(
        permissions,
        validatedPath,
        hasDescendants,
      );
      if (denyingPatterns.length > 0) {
        return toolError(
          runtime,
          "delete",
          `Error: permission denied for write on ${validatedPath} (matches deny rule(s): ${denyingPatterns.join(", ")})`,
        );
      }

      let deleteTarget = validatedPath;
      if (permissions.length > 0) {
        let realTarget: string;
        try {
          realTarget = await resolveParentRealPath(
            resolvedBackend,
            validatedPath,
          );
        } catch (error) {
          return toolError(
            runtime,
            "delete",
            `Error: ${getErrorMessage(error)}`,
          );
        }
        if (crossesRoute(resolvedBackend, validatedPath, realTarget)) {
          return toolError(
            runtime,
            "delete",
            `Error: ${validatedPath} resolves to ${realTarget}, which is served by a different backend`,
          );
        }
        if (realTarget !== validatedPath) {
          const realDenyingPatterns = findDeleteDenyPatterns(
            permissions,
            realTarget,
            hasDescendants,
          );
          if (realDenyingPatterns.length > 0) {
            return toolError(
              runtime,
              "delete",
              `Error: permission denied for write on ${validatedPath} (resolves to ${realTarget})`,
            );
          }
        }
        deleteTarget = realTarget;
      }

      if (!supportsDelete(resolvedBackend)) {
        return toolError(
          runtime,
          "delete",
          `Error: deletion is not available for '${validatedPath}'.`,
        );
      }

      const result: DeleteResult = await runBoundToTarget(
        resolvedBackend,
        permissions,
        deleteTarget,
        {
          create: false,
          describe: `write on ${validatedPath}`,
          errorPrefix: "Error: ",
        },
        (real) =>
          findDeleteDenyPatterns(permissions, real, hasDescendants).length > 0,
        async () => resolvedBackend.delete(deleteTarget),
      );
      if (result.error) {
        return toolError(runtime, "delete", result.error);
      }

      const message = new ToolMessage({
        content: `Deleted ${result.path === undefined || result.path === deleteTarget ? validatedPath : result.path}`,
        tool_call_id: runtime.toolCall?.id as string,
        name: "delete",
        metadata: result.metadata,
      });

      if (result.filesUpdate) {
        return new Command({
          update: { files: result.filesUpdate, messages: [message] },
        });
      }

      return message;
    },
    {
      name: "delete",
      description: customDescription || DELETE_TOOL_DESCRIPTION,
      schema: z.preprocess(
        normalizeFilePathInput,
        z.object({
          file_path: z
            .string()
            .describe(
              "Absolute path to the file to delete. Must be absolute, not relative.",
            ),
        }),
      ),
    },
  );
}

/**
 * Create glob tool using backend.
 */
function createGlobTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
  },
) {
  const { customDescription, permissions } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);
      const { pattern } = input;
      const permission = await checkPermission(
        resolvedBackend,
        permissions,
        "read",
        input.path ?? "/",
      );
      if (permission.error !== undefined) {
        return toolError(runtime, "glob", permission.error);
      }

      // An omitted path keeps the backend's own default root.
      const globResult = await resolvedBackend.glob(
        pattern,
        input.path === undefined ? undefined : permission.path,
      );

      if (globResult.error) {
        return toolError(
          runtime,
          "glob",
          `Error finding files: ${globResult.error}`,
        );
      }

      const infos = await filterByPermissions(
        resolvedBackend,
        globResult.files ?? [],
        permissions,
        "read",
        (info) => info.path,
      );

      if (infos.length === 0) {
        return `No files found matching pattern '${pattern}'`;
      }

      const paths = infos.map((info) => info.path);
      const result = truncateIfTooLong(paths);

      if (Array.isArray(result)) {
        return result.join("\n");
      }
      return result;
    },
    {
      name: "glob",
      description: customDescription || GLOB_TOOL_DESCRIPTION,
      schema: z.object({
        pattern: z
          .string()
          .describe(
            "Glob pattern to match files (e.g., '**/*.py', '*.txt', '/subdir/**/*.md')",
          ),
        path: z
          .string()
          .optional()
          .describe(
            "Base directory to search from. Defaults to the backend's default root.",
          ),
      }),
    },
  );
}

/**
 * Create grep tool using backend.
 */
function createGrepTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
    includeExecution: boolean;
    grepMaxCount: number | null;
  },
) {
  const { customDescription, permissions, includeExecution, grepMaxCount } =
    options;
  const caseSensitiveSchema = z.object({
    pattern: z
      .string()
      .describe("Literal text pattern to search for (not regex)"),
    path: z
      .string()
      .optional()
      .default("/")
      .describe("Base path to search from (default: /)"),
    glob: z
      .string()
      .optional()
      .nullable()
      .default(null)
      .describe("Optional glob pattern to filter files (e.g., '*.py')"),
    max_count: z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .nullable()
      .default(null)
      .describe(
        "Optional cap on the total number of matches returned across all files. " +
          "Leave unset to use the configured default. When the cap is hit, results " +
          "are truncated and a note says so; narrow the pattern or path to see the rest.",
      ),
    output_mode: z
      .enum(["files_with_matches", "content", "count"])
      .optional()
      .default("content")
      .describe(
        "Output format: 'files_with_matches' lists matching file paths, 'content' shows matching lines (default), 'count' shows match counts per file",
      ),
  });
  const schema = caseSensitiveSchema.extend({
    ignore_case: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Match the pattern case-insensitively. Use it when you don't know how the text " +
          "is capitalized, such as terms in prose or documents you haven't read.",
      ),
  });
  const offerIgnoreCase =
    typeof backend === "function" ||
    ("supportsGrepIgnoreCase" in backend &&
      backend.supportsGrepIgnoreCase === true);
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);
      const {
        pattern,
        path = "/",
        glob = null,
        output_mode = "content",
      } = input;
      const ignoreCase = "ignore_case" in input && input.ignore_case === true;
      const foldCase =
        ignoreCase && resolvedBackend.supportsGrepIgnoreCase === true;
      const permission = await checkPermission(
        resolvedBackend,
        permissions,
        "read",
        path,
      );
      if (permission.error !== undefined) {
        return toolError(runtime, "grep", permission.error);
      }

      // A per-call max_count overrides the configured middleware default.
      const maxCount = input.max_count ?? grepMaxCount;
      const result = await resolvedBackend.grep(
        pattern,
        permission.path,
        glob,
        maxCount,
        foldCase ? { ignoreCase: true } : undefined,
      );

      if (result.error) {
        return toolError(runtime, "grep", result.error);
      }

      const matches = await filterByPermissions(
        resolvedBackend,
        result.matches ?? [],
        permissions,
        "read",
        (m) => m.path,
      );

      // The backend can't fold case, so say the search was case-sensitive
      // rather than let a miss read as "not there".
      const caseNote =
        ignoreCase && !foldCase ? `\n\n${GREP_CASE_SENSITIVE_NOTE}` : "";

      if (matches.length === 0) {
        return `No matches found for pattern '${pattern}'${caseNote}`;
      }

      const formatted = formatGrepMatches(
        matches.map((m) => ({
          ...m,
          text: clipGrepLine(m.text, pattern, foldCase),
        })),
        output_mode,
      );
      const truncated = truncateIfTooLong(formatted);
      let content =
        typeof truncated === "string" ? truncated : truncated.join("\n");

      if (result.truncated) {
        content += `\n\n${GREP_TRUNCATION_NOTE}`;
      }
      return content + caseNote;
    },
    {
      name: "grep",
      description:
        customDescription || getGrepToolDescription(includeExecution),
      schema: offerIgnoreCase ? schema : caseSensitiveSchema,
    },
  );
}

/**
 * Create execute tool using backend.
 */
function createExecuteTool(
  backend: AnyBackendProtocol | BackendFactory,
  options: {
    customDescription: string | undefined;
    permissions: FilesystemPermission[];
    hasGrep: boolean;
    hasGlob: boolean;
  },
) {
  const { customDescription, permissions, hasGrep, hasGlob } = options;
  return tool(
    async (input, runtime: ToolRuntime) => {
      const resolvedBackend = await resolveBackend(backend, runtime);

      // Runtime check - fail gracefully if not supported
      if (!isSandboxBackend(resolvedBackend)) {
        return (
          "Error: Execution not available. This agent's backend " +
          "does not support command execution (SandboxBackendProtocol). " +
          "To use the execute tool, provide a backend that implements SandboxBackendProtocol."
        );
      }

      // Guard against factory-backed sandbox backends used with permissions.
      // The startup check skips factory backends since they can't be resolved
      // at configuration time — this catches that case at invocation.
      if (
        permissions.length > 0 &&
        !allPathsScopedToRoutes(permissions, resolvedBackend)
      ) {
        return (
          "Error: Execution not available. Filesystem permissions cannot be " +
          "used with a backend that supports command execution because shell " +
          "commands can access any path, making path-based rules ineffective."
        );
      }

      const result = await resolvedBackend.execute(input.command);

      // Format output for LLM consumption
      const parts = [result.output];

      if (result.exitCode !== null) {
        const status = result.exitCode === 0 ? "succeeded" : "failed";
        parts.push(`\n[Command ${status} with exit code ${result.exitCode}]`);
      }

      if (result.truncated) {
        parts.push("\n[Output was truncated due to size limits]");
      }

      return parts.join("");
    },
    {
      name: "execute",
      description:
        customDescription || getExecuteToolDescription(hasGrep, hasGlob),
      schema: z.object({
        command: z.string().describe("The shell command to execute"),
      }),
    },
  );
}

/**
 * Options for creating filesystem middleware.
 */
export interface FilesystemMiddlewareOptions {
  /** Backend instance or factory (default: StateBackend) */
  backend?: AnyBackendProtocol | BackendFactory;
  /** Optional filesystem-specific usage guidance. Omitted by default because tool schemas provide it. */
  systemPrompt?: string | null;
  /**
   * Optional descriptions for built-in filesystem tools.
   *
   * Keys correspond to {@link FsToolName}. Descriptions for tools that are not
   * enabled by the `tools` allowlist are ignored because those tools are not
   * exposed to the model.
   */
  customToolDescriptions?: Partial<Record<FsToolName, string>> | null;
  /**
   * Allowlist of built-in filesystem tools to expose to the model.
   *
   * - `undefined`, `null`, and `"all"` preserve the default behavior: every
   *   filesystem tool is registered, subject to backend capability filtering.
   * - Passing an array restricts the middleware to only those tool names.
   * - `read_file` must be included in every explicit array because it is used
   *   by normal file-inspection flows and by large-result recovery guidance.
   * - Backend capability checks still narrow the final visible tool set. For
   *   example, `execute` is removed when the resolved backend does not support
   *   command execution, even if it appears in this allowlist.
   * - User-provided non-filesystem tools are not affected by this allowlist.
   *
   *
   * @example Read/search-only filesystem access
   * ```ts
   * createFilesystemMiddleware({
   *   tools: ["read_file", "ls", "glob", "grep"],
   * });
   * ```
   */
  tools?: readonly FsToolName[] | "all" | null;
  /** Optional token limit before evicting a tool result to the filesystem (default: 20000 tokens, ~80KB) */
  toolTokenLimitBeforeEvict?: number | null;
  /** Optional token limit before evicting a HumanMessage to the filesystem (default: 50000 tokens, ~200KB) */
  humanMessageTokenLimitBeforeEvict?: number | null;
  /**
   * Filesystem permission rules enforced on every tool call.
   *
   * Rules are evaluated in declaration order; first match wins; permissive
   * default. Applies to `ls`, `read_file`, `write_file`, `edit_file`,
   * `glob`, and `grep`.
   *
   * Paths are canonicalized (`.` and empty segments dropped) before matching.
   * With `FilesystemBackend` (or a `CompositeBackend` route to one), rules
   * are also checked against the symlink-resolved target, and a deny on either
   * form blocks the call — so allow rules must cover a symlink's target, not
   * just the link.
   *
   * **Note on `execute`**: permissions are not enforced on `execute` because
   * shell commands can access any path regardless of path-based rules. Using
   * permissions with an execution-capable backend (one where `isSandboxBackend`
   * returns `true`) throws a `ConfigurationError` unless either:
   *
   * - `execute` is disabled via `tools`, or
   * - the backend is a `CompositeBackend` and every permission path is scoped to
   *   a route prefix.
   *
   * When omitted or empty, all filesystem operations are permitted.
   */
  permissions?: FilesystemPermission[];
  /**
   * Default cap on the number of matches the grep tool returns (default: 1000).
   *
   * When the cap is hit, the returned matches are flagged as truncated and a
   * note tells the model to narrow the search. A per-call `max_count` tool
   * argument overrides this default. Set to `null` to disable the cap.
   */
  grepMaxCount?: number | null;
  /**
   * Keep binary `read_file` content and inline `HumanMessage` media out of
   * message history (default: `false`).
   *
   * Payloads are written to `/blobs` on the backend and state keeps a
   * content-addressed reference instead; model requests are rehydrated from
   * the backend. `HumanMessage` payloads added since the last model response
   * are replaced starting at the next model call, so the original input
   * write still lands in checkpoint history for that turn. Useful with
   * sandbox backends. Has no effect when `/blobs` routes to a `StateBackend`,
   * since that backend stores files as part of graph state — offloading
   * there would just relocate the bytes to a different key within the same
   * checkpoint, not out of it.
   */
  offloadBinaryContent?: boolean;
}

/**
 * Returns true only when backend exposes route prefixes (CompositeBackend) and
 * every permission path is scoped under one of them.
 */
function normalizeFilesystemTools(
  tools: readonly FsToolName[] | "all" | null | undefined,
): ReadonlySet<FsToolName> | null {
  if (tools == null || tools === "all") {
    return null;
  }

  const enabledTools = new Set(tools);
  if (!enabledTools.has("read_file")) {
    throw new Error(
      "read_file must be included in tools; it is required by FilesystemMiddleware",
    );
  }

  return enabledTools;
}

function allPathsScopedToRoutes(
  permissions: FilesystemPermission[],
  backend: AnyBackendProtocol,
): boolean {
  if (!CompositeBackend.isInstance(backend)) {
    return false;
  }

  const prefixes = backend.routePrefixes;
  if (prefixes.length === 0) {
    return false;
  }

  return permissions.every((rule) =>
    rule.paths.every((path) =>
      prefixes.some((prefix) => {
        const normalizedRoute = prefix.endsWith("/") ? prefix : `${prefix}/`;
        const routeRoot = normalizedRoute.slice(0, -1);
        return path === routeRoot || path.startsWith(normalizedRoute);
      }),
    ),
  );
}

/** Whether `path` resolves to a `StateBackend`, recursing through composite routing. */
function routesToStateBackend(
  backend: AnyBackendProtocol,
  path: string,
): boolean {
  if (CompositeBackend.isInstance(backend)) {
    const [routed, routedPath] = backend.resolveBackendForPath(path);
    return routesToStateBackend(routed, routedPath);
  }
  return StateBackend.isInstance(backend);
}

/**
 * Whether `response` is the `{ structuredResponse, messages }` shape a
 * provider-strategy structured-output call can return instead of a plain
 * `AIMessage`. The agent framework only recognizes this shape at the
 * outermost `wrapModelCall` return value — returning a `Command` instead
 * discards `structuredResponse` with no way to carry it through the Command.
 */
function hasStructuredResponse(
  response: unknown,
): response is { structuredResponse: unknown; messages: unknown[] } {
  return (
    typeof response === "object" &&
    response !== null &&
    "structuredResponse" in response &&
    "messages" in response
  );
}

const REJECTED_FILE_CONTENT_TEXT =
  "Unsupported content. The file may be invalid, too large, or of an unsupported mime-type.";

/**
 * No LangChain error class captures "the provider rejected this request"
 * generically, so this checks the raw HTTP status providers' client SDKs set
 * on their errors instead. `ContextOverflowError` is excluded because it's a
 * different, already-handled problem, and retrying it with stripped file
 * content wouldn't fix an oversized prompt.
 */
function isRejectedRequestError(error: unknown): boolean {
  if (ContextOverflowError.isInstance(error)) {
    return false;
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status: unknown }).status === 400
  );
}

/**
 * Only messages carrying multimodal blocks after the last `AIMessage` are
 * candidates for replacement, since anything earlier was already accepted by
 * the model in a prior turn. Returns `messages` unchanged if nothing
 * matched, so the caller can tell there was nothing to blame for the
 * rejection.
 */
function replaceRejectedFileContent(
  messages: readonly BaseMessage[],
): BaseMessage[] {
  let lastResponseIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (AIMessage.isInstance(messages[i])) {
      lastResponseIndex = i;
      break;
    }
  }

  let changed = false;
  const result = messages.map((message, index) => {
    if (
      index <= lastResponseIndex ||
      !ToolMessage.isInstance(message) ||
      message.name !== "read_file"
    ) {
      return message;
    }
    const blocks = message.contentBlocks as Array<{ type: string }>;
    if (!blocks.some((block) => MULTIMODAL_BLOCK_TYPES.has(block.type))) {
      return message;
    }
    changed = true;
    return new ToolMessage({
      content: REJECTED_FILE_CONTENT_TEXT,
      tool_call_id: message.tool_call_id,
      name: message.name,
      id: message.id,
      artifact: message.artifact,
      status: message.status,
      metadata: message.metadata,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
    });
  });
  return changed ? result : (messages as BaseMessage[]);
}

/**
 * Create middleware that provides built-in filesystem tools and optional custom
 * prompt guidance.
 *
 * By default, the middleware registers every built-in filesystem tool listed in
 * {@link FILESYSTEM_TOOL_NAMES}. Use {@link FilesystemMiddlewareOptions.tools}
 * to narrow that set for read-only, search-only, or otherwise restricted
 * agents. The allowlist only controls built-in filesystem tools; custom tools
 * from the agent or other middleware are left untouched.
 *
 * The middleware also filters tools whose backend capabilities are unavailable
 * at request time. In particular, `execute` is only visible when the resolved
 * backend supports command execution.
 *
 * @param options Filesystem middleware configuration.
 * @returns Agent middleware that contributes filesystem state, tools, prompt
 * guidance, permission checks, and large-result eviction.
 *
 * @example Read-only filesystem middleware
 * ```ts
 * const middleware = createFilesystemMiddleware({
 *   tools: ["read_file", "ls", "glob", "grep"],
 * });
 * ```
 */
export function createFilesystemMiddleware(
  options: FilesystemMiddlewareOptions = {},
) {
  const {
    backend = (runtime: BackendRuntime) => new StateBackend(runtime),
    systemPrompt: customSystemPrompt = null,
    customToolDescriptions = null,
    toolTokenLimitBeforeEvict = 20000,
    humanMessageTokenLimitBeforeEvict = 50000,
    permissions = [],
    tools: filesystemTools = null,
    grepMaxCount = DEFAULT_GREP_MAX_COUNT,
    offloadBinaryContent = false,
  } = options;
  // Routing through a CompositeBackend can't be checked safely here (needs
  // the backend adapted first, which isn't possible synchronously for a
  // factory `backend`); this only catches the direct case.
  const backendIsStateBackend = StateBackend.isInstance(backend);
  if (offloadBinaryContent && backendIsStateBackend) {
    // oxlint-disable-next-line no-console
    console.warn(
      "offloadBinaryContent has no effect: the backend is a StateBackend, which keeps files as part of checkpointed state.",
    );
  }
  // Shared across every call/thread this middleware instance serves — safe
  // since every key is a SHA-256 digest of its own value, so a hit is only
  // reachable by a caller who already has that exact reference.
  const blobCache =
    offloadBinaryContent && !backendIsStateBackend ? new BlobCache() : null;
  const enabledFilesystemTools = normalizeFilesystemTools(filesystemTools);
  const executeToolEnabled =
    enabledFilesystemTools == null || enabledFilesystemTools.has("execute");

  if (permissions.length > 0) {
    validatePermissionPaths(permissions);
  }

  if (
    permissions.length > 0 &&
    executeToolEnabled &&
    typeof backend !== "function" &&
    isSandboxBackend(backend) &&
    !allPathsScopedToRoutes(permissions, backend)
  ) {
    throw new Error(
      "Filesystem permissions cannot be used with a backend that supports command " +
        "execution. Shell commands can access any path, making path-based rules " +
        "ineffective. Either remove permissions, use a backend without execution " +
        "support, or use a CompositeBackend with all permission paths scoped to a " +
        "route prefix.",
    );
  }

  const baseSystemPrompt = customSystemPrompt ?? null;
  const configuredToolNames =
    enabledFilesystemTools ?? new Set<FsToolName>(FILESYSTEM_TOOL_NAMES);

  /**
   * All tools including execute
   * (execute will be filtered at runtime if backend doesn't support it)
   */
  const allToolsByName = {
    ls: createLsTool(backend, {
      customDescription: customToolDescriptions?.ls,
      permissions,
    }),
    read_file: createReadFileTool(backend, {
      customDescription: customToolDescriptions?.read_file,
      toolTokenLimitBeforeEvict,
      permissions,
    }),
    write_file: createWriteFileTool(backend, {
      customDescription: customToolDescriptions?.write_file,
      permissions,
    }),
    edit_file: createEditFileTool(backend, {
      customDescription: customToolDescriptions?.edit_file,
      permissions,
    }),
    delete: createDeleteTool(backend, {
      customDescription: customToolDescriptions?.delete,
      permissions,
    }),
    glob: createGlobTool(backend, {
      customDescription: customToolDescriptions?.glob,
      permissions,
    }),
    grep: createGrepTool(backend, {
      customDescription: customToolDescriptions?.grep,
      permissions,
      includeExecution:
        configuredToolNames.has("execute") &&
        typeof backend !== "function" &&
        isSandboxBackend(backend),
      grepMaxCount,
    }),
    execute: createExecuteTool(backend, {
      customDescription: customToolDescriptions?.execute,
      permissions,
      hasGrep: configuredToolNames.has("grep"),
      hasGlob: configuredToolNames.has("glob"),
    }),
  } satisfies Record<FsToolName, unknown>;
  const allTools = FILESYSTEM_TOOL_NAMES.filter(
    (name) =>
      enabledFilesystemTools == null || enabledFilesystemTools.has(name),
  ).map((name) => allToolsByName[name]);
  // Retain the built-in delete tool instance so backend-capability filtering
  // removes only this middleware's own tool, never an unrelated caller-supplied
  // tool that happens to be named "delete".
  const builtInDeleteTool = allToolsByName.delete;

  async function processToolMessage(
    msg: ToolMessage,
    runtime: Record<string, unknown> | undefined,
    state: Record<string, unknown>,
    fallbackToolCallId?: string,
  ) {
    if (!toolTokenLimitBeforeEvict) {
      return { message: msg, filesUpdate: null };
    }

    if (
      msg.name &&
      TOOLS_EXCLUDED_FROM_EVICTION.includes(
        msg.name as (typeof TOOLS_EXCLUDED_FROM_EVICTION)[number],
      )
    ) {
      return { message: msg, filesUpdate: null };
    }

    const textContent = stringifyToolContent(msg.content);
    if (textContent.length <= toolTokenLimitBeforeEvict * NUM_CHARS_PER_TOKEN) {
      return { message: msg, filesUpdate: null };
    }

    const resolvedBackend = await resolveBackend(backend, {
      ...runtime,
      state,
    });
    const sanitizedId = sanitizeToolCallId(
      fallbackToolCallId || msg.tool_call_id,
    );
    const fileId =
      new TextEncoder().encode(sanitizedId).length > 128
        ? `call-${crypto.randomUUID()}`
        : sanitizedId;
    const evictPath = `/large_tool_results/${fileId}.txt`;

    const writeResult = await resolvedBackend.write(evictPath, textContent);

    const contentSample = createContentPreview(textContent);
    const replacementText = writeResult.error
      ? `Tool result too large, but the result could not be saved to the filesystem: ${writeResult.error}`
      : TOO_LARGE_TOOL_MSG.replace(
          "{tool_call_id}",
          msg.tool_call_id.length > 32
            ? `${msg.tool_call_id.slice(0, 32)}...`
            : msg.tool_call_id,
        )
          .replace("{file_path}", evictPath)
          .replace("{content_sample}", contentSample);

    const truncatedMessage = new ToolMessage({
      content: buildEvictedContent(msg, replacementText, isImageBlock),
      tool_call_id: msg.tool_call_id,
      name: msg.name,
      id: msg.id,
      artifact: msg.artifact,
      status: msg.status,
      metadata: msg.metadata,
      additional_kwargs: msg.additional_kwargs,
      response_metadata: msg.response_metadata,
    });

    return {
      message: truncatedMessage,
      filesUpdate: writeResult.error ? null : writeResult.filesUpdate,
    };
  }

  return createMiddleware({
    name: "FilesystemMiddleware",
    tracePolicy: { processInputs: omitPayload },
    stateSchema: FilesystemStateSchema,
    tools: allTools,
    async beforeAgent(state) {
      if (!humanMessageTokenLimitBeforeEvict) {
        return undefined;
      }

      const messages = state.messages;
      if (!messages || messages.length === 0) {
        return undefined;
      }

      const last = messages[messages.length - 1];
      if (!HumanMessage.isInstance(last)) {
        return undefined;
      }

      if (last.additional_kwargs?.lc_evicted_to) {
        return undefined;
      }

      const contentStr = extractTextFromMessage(last);
      const threshold = NUM_CHARS_PER_TOKEN * humanMessageTokenLimitBeforeEvict;
      if (contentStr.length <= threshold) {
        return undefined;
      }

      const resolvedBackend = await resolveBackend(backend, {
        state: state || {},
      } as BackendRuntime);

      const fileId = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      const filePath = `/conversation_history/${fileId}`;
      const writeResult = await resolvedBackend.write(filePath, contentStr);

      if (writeResult.error) {
        return undefined;
      }

      const taggedMessage = new HumanMessage({
        content: last.content as any,
        id: last.id,
        additional_kwargs: {
          ...last.additional_kwargs,
          lc_evicted_to: filePath,
        },
        response_metadata: { ...last.response_metadata },
      });

      const result: Record<string, unknown> = {
        messages: [taggedMessage],
      };
      if (writeResult.filesUpdate) {
        result.files = writeResult.filesUpdate;
      }
      return result;
    },
    wrapModelCall: async (request, handler) => {
      // Check if backend supports execution
      const resolvedBackend = await resolveBackend(backend, {
        ...request.runtime,
        state: request.state,
      });
      const supportsExecution = isSandboxBackend(resolvedBackend);
      const backendSupportsDelete = supportsDelete(resolvedBackend);

      // Filter tools based on backend capabilities. Execution is filtered by
      // name, but delete is filtered by instance identity so that only this
      // middleware's built-in delete tool is removed when the backend cannot
      // delete — an unrelated caller-supplied tool named "delete" is untouched.
      let tools = request.tools;
      if (!supportsExecution || !backendSupportsDelete) {
        tools = tools.filter(
          (t: { name: string }) =>
            (supportsExecution || t.name !== "execute") &&
            (backendSupportsDelete || t !== builtInDeleteTool),
        );
      }

      // Tool schemas carry the built-in usage guidance. Preserve only explicit
      // caller guidance, rather than adding a redundant filesystem prompt.
      const newSystemMessage = baseSystemPrompt
        ? request.systemMessage.concat(baseSystemPrompt)
        : request.systemMessage;

      let messages = request.messages;
      if (humanMessageTokenLimitBeforeEvict && messages) {
        const hasTagged = messages.some(
          (msg: any) =>
            HumanMessage.isInstance(msg) &&
            msg.additional_kwargs?.lc_evicted_to,
        );
        if (hasTagged) {
          messages = messages.map((msg: any) => {
            if (
              HumanMessage.isInstance(msg) &&
              msg.additional_kwargs?.lc_evicted_to
            ) {
              return buildTruncatedHumanMessage(
                msg,
                msg.additional_kwargs.lc_evicted_to as string,
              );
            }
            return msg;
          });
        }
      }

      let offloadedHuman: unknown[] = [];
      // Offloading here would just relocate bytes to a different checkpoint
      // key, not out of it — so hydrating them back would be pointless too;
      // gate the whole block on one check, same as the read_file offload side.
      if (
        blobCache &&
        !routesToStateBackend(resolvedBackend, `${BLOBS_PREFIX}/`)
      ) {
        offloadedHuman = await offloadHumanMessages(
          { stateMessages: request.state.messages ?? [], pending: [] },
          resolvedBackend,
          BLOBS_PREFIX,
          blobCache,
        );

        messages = (await hydrateMessages(
          messages,
          resolvedBackend,
          BLOBS_PREFIX,
          blobCache,
        )) as typeof messages;
      } else if (messages) {
        // References this agent can't load (e.g. from a forked parent) become a notice the model accepts.
        messages = withoutBlobRefs(messages);
      }

      const finalRequest = {
        ...request,
        tools,
        messages,
        systemMessage: newSystemMessage,
      };

      // The `messages` reducer upserts by id, so folding our replacement into
      // a response's own `messages` array overwrites the original in state
      // instead of duplicating it. The plain-AIMessage branch's Command
      // doesn't need to include `response` itself, since `lastAiMessage`
      // already tracks it independently — unlike `extra` (unsupported-content
      // replacements), which only ever lives in the Command we build here.
      const foldOffload = (
        response: unknown,
        extra: unknown[] = [],
      ): AIMessage | Command => {
        if (offloadedHuman.length === 0 && extra.length === 0) {
          return response as AIMessage;
        }
        if (hasStructuredResponse(response)) {
          return {
            ...response,
            messages: [...extra, ...offloadedHuman, ...response.messages],
          } as unknown as AIMessage;
        }
        return new Command({
          update: {
            messages:
              extra.length === 0
                ? offloadedHuman
                : [...extra, ...offloadedHuman, response],
          },
        });
      };

      try {
        const response = await handler(finalRequest);
        return foldOffload(response);
      } catch (error) {
        if (!isRejectedRequestError(error)) {
          throw error;
        }
        const replaced = replaceRejectedFileContent(finalRequest.messages);
        if (replaced === finalRequest.messages) {
          throw error;
        }
        const retryResponse = await handler({
          ...finalRequest,
          messages: replaced,
        });
        const replacements = replaced.filter(
          (msg, i) => msg !== finalRequest.messages[i],
        );
        return foldOffload(retryResponse, replacements);
      }
    },
    wrapToolCall: async (request, handler) => {
      const parallelMutationError = parallelFileMutationError(request);
      if (parallelMutationError) return parallelMutationError;
      const toolName = request.toolCall?.name;
      let result = await handler(request);

      if (blobCache && toolName === "read_file") {
        const resolvedBackend = await resolveBackend(backend, {
          ...request.runtime,
          state: request.state,
        });
        // Offloading here would just relocate bytes to a different checkpoint key, not out of it.
        if (!routesToStateBackend(resolvedBackend, `${BLOBS_PREFIX}/`)) {
          result = (await offloadToolResult(
            result,
            resolvedBackend,
            BLOBS_PREFIX,
            new Map(),
          )) as typeof result;
        }
      }

      if (
        !toolTokenLimitBeforeEvict ||
        (toolName &&
          TOOLS_EXCLUDED_FROM_EVICTION.includes(
            toolName as (typeof TOOLS_EXCLUDED_FROM_EVICTION)[number],
          ))
      ) {
        return result;
      }

      if (ToolMessage.isInstance(result)) {
        const processed = await processToolMessage(
          result,
          request.runtime,
          request.state,
          request.toolCall?.id,
        );

        if (processed.filesUpdate) {
          return new Command({
            update: {
              files: processed.filesUpdate,
              messages: [processed.message],
            },
          });
        }

        return processed.message;
      }

      if (isCommand(result)) {
        const update = result.update as any;
        if (!update?.messages) {
          return result;
        }

        let hasLargeResults = false;
        const accumulatedFiles: Record<string, FileData> = update.files
          ? { ...update.files }
          : {};
        const processedMessages: ToolMessage[] = [];

        for (const msg of update.messages) {
          if (ToolMessage.isInstance(msg)) {
            const processed = await processToolMessage(
              msg,
              request.runtime,
              request.state,
              request.toolCall?.id,
            );
            processedMessages.push(processed.message);

            if (processed.filesUpdate) {
              hasLargeResults = true;
              Object.assign(accumulatedFiles, processed.filesUpdate);
            }
          } else {
            processedMessages.push(msg);
          }
        }

        if (hasLargeResults) {
          return new Command({
            update: {
              ...update,
              messages: processedMessages,
              files: accumulatedFiles,
            },
          });
        }
      }

      return result;
    },
  });
}
