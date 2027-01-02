/**
 * Shared utility functions for memory backend implementations.
 *
 * This module contains both user-facing string formatters and structured
 * helpers used by backends and the composite router. Structured helpers
 * enable composition without fragile string parsing.
 */

import micromatch from "micromatch";
import {
  AnyBackendProtocol,
  AnySandboxProtocol,
  applyGrepMaxCount,
  BackendProtocolV1,
  BackendProtocolV2,
  FileData,
  FileDataV1,
  FileDataV2,
  GlobResult,
  GrepMatch,
  GrepResult,
  LsResult,
  ReadRawResult,
  ReadResult,
  SandboxBackendProtocolV2,
} from "./protocol.js";
import { getRealpath, setRealpath } from "./realpath.js";
import { getPin, setPin } from "./pin.js";

// Constants
export const EMPTY_CONTENT_WARNING =
  "System reminder: File exists but has empty contents";
export const MAX_LINE_LENGTH = 5000;
export const LINE_NUMBER_WIDTH = 6;
export const TOOL_RESULT_TOKEN_LIMIT = 20000; // Same threshold as eviction
export const TRUNCATION_GUIDANCE =
  "... [results truncated, try being more specific with your parameters]";

/**
 * Normalize model- or caller-supplied text pagination bounds.
 *
 * Every backend must slice content and calculate pagination metadata from the
 * same normalized values. Otherwise a fractional or negative argument could
 * return one window while advertising a different `nextOffset`.
 *
 * Binary reads do not use this helper because their backend contract ignores
 * line-based offset and limit values.
 */
export function normalizeReadPagination(
  offset: number,
  limit: number,
): { offset: number; limit: number } {
  return {
    offset: Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0,
    limit: Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0,
  };
}

const MIME_TYPES: Record<string, string> = {
  // images
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".heic": "image/heic",
  ".heif": "image/heif",

  // audio
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".aiff": "audio/aiff",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",

  // video
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mpeg": "video/mpeg",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".flv": "video/x-flv",
  ".mpg": "video/mpeg",
  ".wmv": "video/x-ms-wmv",
  ".3gpp": "video/3gpp",

  // documents
  ".pdf": "application/pdf",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",

  // text / code — explicit entries give a specific MIME type (e.g.
  // text/markdown, text/css, application/json) rather than the generic
  // "text/plain" default that unknown extensions fall through to.
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".csv": "text/csv",
  ".xml": "text/xml",
  ".json": "application/json",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".cjs": "application/javascript",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".jsx": "text/plain",
  ".py": "text/plain",
  ".rb": "text/plain",
  ".java": "text/plain",
  ".c": "text/plain",
  ".cpp": "text/plain",
  ".h": "text/plain",
  ".hpp": "text/plain",
  ".go": "text/plain",
  ".rs": "text/plain",
  ".sh": "text/plain",
  ".bash": "text/plain",
  ".zsh": "text/plain",
  ".yaml": "text/plain",
  ".yml": "text/plain",
  ".toml": "text/plain",
  ".ini": "text/plain",
  ".cfg": "text/plain",
  ".conf": "text/plain",
  ".env": "text/plain",
  ".log": "text/plain",
  ".sql": "text/plain",
  ".graphql": "text/plain",
  ".proto": "text/plain",
  ".r": "text/plain",
  ".swift": "text/plain",
  ".kt": "text/plain",
  ".kts": "text/plain",
  ".scala": "text/plain",
  ".dart": "text/plain",
  ".lua": "text/plain",
  ".pl": "text/plain",
  ".pm": "text/plain",
  ".php": "text/plain",
  ".ex": "text/plain",
  ".exs": "text/plain",
  ".erl": "text/plain",
  ".hs": "text/plain",
  ".ml": "text/plain",
  ".mli": "text/plain",
  ".vue": "text/plain",
  ".svelte": "text/plain",
  ".astro": "text/plain",
  ".tf": "text/plain",
  ".cmake": "text/plain",
  ".makefile": "text/plain",
  ".dockerfile": "text/plain",
  ".gitignore": "text/plain",
  ".dockerignore": "text/plain",
  ".editorconfig": "text/plain",
};

function basename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const slashIdx = normalized.lastIndexOf("/");
  return slashIdx === -1 ? normalized : normalized.slice(slashIdx + 1);
}

function extname(filePath: string): string {
  const name = basename(filePath);
  const dotIdx = name.lastIndexOf(".");
  return dotIdx <= 0 ? "" : name.slice(dotIdx);
}

/**
 * Sanitize tool_call_id to prevent path traversal and separator issues.
 *
 * Replaces dangerous characters (., /, \) with underscores.
 */
export function sanitizeToolCallId(toolCallId: string): string {
  return toolCallId.replace(/\./g, "_").replace(/\//g, "_").replace(/\\/g, "_");
}

export interface FormattedContentWithLineNumbers {
  /** Complete line-numbered display text. */
  text: string;
  /**
   * Character offsets immediately after each complete source line.
   *
   * A long source line may span several display rows (`12`, `12.1`, ...),
   * but contributes only one boundary after its final chunk.
   */
  sourceLineBoundaries: Array<{ sourceLine: number; endOffset: number }>;
}

/**
 * Format file content with line numbers and structured source-line boundaries.
 *
 * The boundaries let downstream size limiting truncate only after complete
 * source lines without reparsing the rendered gutter. This keeps presentation
 * details (padding, tab separators, and continuation labels) encapsulated in
 * the formatter that creates them.
 */
export function formatContentWithLineNumbersAndBoundaries(
  content: string | string[],
  startLine: number = 1,
): FormattedContentWithLineNumbers {
  let lines: string[];
  if (typeof content === "string") {
    lines = content.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines = lines.slice(0, -1);
    }
  } else {
    lines = content;
  }

  const resultLines: string[] = [];
  const sourceLineBoundaries: Array<{
    sourceLine: number;
    endOffset: number;
  }> = [];
  let renderedLength = 0;

  const appendRow = (
    row: string,
    sourceLine: number,
    completesSourceLine: boolean,
  ) => {
    if (resultLines.length > 0) renderedLength += 1; // Inter-row newline.
    resultLines.push(row);
    renderedLength += row.length;
    if (completesSourceLine) {
      sourceLineBoundaries.push({ sourceLine, endOffset: renderedLength });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + startLine;

    if (line.length <= MAX_LINE_LENGTH) {
      appendRow(
        `${lineNum.toString().padStart(LINE_NUMBER_WIDTH)}\t${line}`,
        lineNum,
        true,
      );
      continue;
    }

    const numChunks = Math.ceil(line.length / MAX_LINE_LENGTH);
    for (let chunkIdx = 0; chunkIdx < numChunks; chunkIdx++) {
      const start = chunkIdx * MAX_LINE_LENGTH;
      const end = Math.min(start + MAX_LINE_LENGTH, line.length);
      const chunk = line.substring(start, end);
      const marker = chunkIdx === 0 ? `${lineNum}` : `${lineNum}.${chunkIdx}`;
      appendRow(
        `${marker.padStart(LINE_NUMBER_WIDTH)}\t${chunk}`,
        lineNum,
        chunkIdx === numChunks - 1,
      );
    }
  }

  return { text: resultLines.join("\n"), sourceLineBoundaries };
}

/**
 * Format file content with line numbers (cat -n style).
 *
 * Lines longer than `MAX_LINE_LENGTH` are split into continuation rows such as
 * `5.1` and `5.2`. Use `formatContentWithLineNumbersAndBoundaries` when a
 * caller also needs safe source-line truncation points.
 */
export function formatContentWithLineNumbers(
  content: string | string[],
  startLine: number = 1,
): string {
  return formatContentWithLineNumbersAndBoundaries(content, startLine).text;
}

/**
 * Join file content into the unmodified source body of a `read_file` result.
 *
 * Source lines are emitted unchanged, with no numbering. A status header
 * carries the line-range metadata separately, so nothing here needs to
 * encode line numbers or escape anything.
 */
export function formatSourceBlock(content: string | string[]): string {
  let lines: string[];
  if (typeof content === "string") {
    lines = content.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines = lines.slice(0, -1);
    }
  } else {
    lines = content;
  }
  return lines.join("\n");
}

/**
 * Check if content is empty and return warning message.
 *
 * @param content - Content to check
 * @returns Warning message if empty, null otherwise
 */
export function checkEmptyContent(content: string): string | null {
  if (!content || content.trim() === "") {
    return EMPTY_CONTENT_WARNING;
  }
  return null;
}

/**
 * Convert FileData to plain string content.
 *
 * @param fileData - FileData object with 'content' key
 * @returns Content as string with lines joined by newlines
 */
export function fileDataToString(fileData: FileData): string {
  if (Array.isArray(fileData.content)) {
    return fileData.content.join("\n");
  }
  if (typeof fileData.content === "string") {
    return fileData.content;
  }
  throw new Error("Cannot convert binary FileData to string");
}

/**
 * Type guard to check if FileData contains binary content (Uint8Array).
 *
 * @param data - FileData to check
 * @returns True if the content is a Uint8Array (binary)
 */
export function isFileDataBinary(
  data: FileData,
): data is FileDataV2 & { content: Uint8Array } {
  return ArrayBuffer.isView(data.content);
}

/**
 * Create a FileData object.
 *
 * Defaults to v2 format (content as single string). Pass `fileFormat: "v1"` for
 * backward compatibility with older readers during a rolling deployment.
 * Binary content (Uint8Array) is only supported with v2.
 *
 * @param content - File content as a string or binary Uint8Array (v2 only)
 * @param createdAt - Optional creation timestamp (ISO format), defaults to now
 * @param fileFormat - Storage format: "v2" (default) or "v1" (legacy line array)
 * @returns FileData in the requested format
 */
export function createFileData(
  content: string | Uint8Array,
  createdAt?: string,
  fileFormat: "v1" | "v2" = "v2",
  mimeType?: string,
): FileData {
  const now = new Date().toISOString();

  if (fileFormat === "v1" && ArrayBuffer.isView(content)) {
    throw new Error(
      "Binary data is not supported with v1 file formats. Please use v2 file format",
    );
  }

  if (fileFormat === "v2") {
    if (ArrayBuffer.isView(content)) {
      return {
        content: new Uint8Array(
          content.buffer,
          content.byteOffset,
          content.byteLength,
        ),
        mimeType: mimeType ?? "application/octet-stream",
        created_at: createdAt || now,
        modified_at: now,
      } as FileDataV2;
    }
    return {
      content,
      mimeType: mimeType ?? "text/plain",
      created_at: createdAt || now,
      modified_at: now,
    } as FileDataV2;
  }

  const lines = typeof content === "string" ? content.split("\n") : content;
  return {
    content: lines,
    created_at: createdAt || now,
    modified_at: now,
  } as FileDataV1;
}

/**
 * Update FileData with new content, preserving creation timestamp.
 *
 * @param fileData - Existing FileData object
 * @param content - New content as string
 * @returns Updated FileData object
 */
export function updateFileData(fileData: FileData, content: string): FileData {
  const now = new Date().toISOString();

  if (isFileDataV1(fileData)) {
    const lines = typeof content === "string" ? content.split("\n") : content;
    return {
      content: lines,
      created_at: fileData.created_at,
      modified_at: now,
    };
  }

  return {
    content,
    mimeType: fileData.mimeType,
    created_at: fileData.created_at,
    modified_at: now,
  };
}

/**
 * Build FileData for write semantics.
 *
 * Text writes preserve an existing file's creation timestamp. Binary writes
 * accept base64 text input and store decoded bytes with the path's MIME type.
 */
function decodeBase64ToBytes(base64: string): Uint8Array {
  const trimmed = base64.trim();
  const payload = trimmed.startsWith("data:")
    ? trimmed.slice(trimmed.indexOf(",") + 1)
    : trimmed;
  const binary = atob(payload.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function createWriteFileData(
  filePath: string,
  content: string,
  fileFormat: "v1" | "v2" = "v2",
  existing?: FileData,
): FileData {
  const mimeType = getMimeType(filePath);
  const createdAt = existing?.created_at;

  if (!isTextMimeType(mimeType)) {
    return fileFormat === "v1"
      ? createFileData(content, createdAt, "v1", mimeType)
      : createFileData(decodeBase64ToBytes(content), createdAt, "v2", mimeType);
  }

  return existing
    ? updateFileData(existing, content)
    : createFileData(content, undefined, fileFormat, mimeType);
}

/**
 * Format file data for read response with line numbers.
 *
 * @param fileData - FileData object
 * @param offset - Line offset (0-indexed)
 * @param limit - Maximum number of lines
 * @returns Formatted content or error message
 */
export function formatReadResponse(
  fileData: FileData,
  offset: number,
  limit: number,
): string {
  if (isFileDataBinary(fileData)) {
    return "Error: Cannot format binary FileData as text";
  }
  const content = fileDataToString(fileData);
  const emptyMsg = checkEmptyContent(content);
  if (emptyMsg) {
    return emptyMsg;
  }

  const lines = content.split("\n");
  const startIdx = offset;
  const endIdx = Math.min(startIdx + limit, lines.length);

  if (startIdx >= lines.length) {
    return `Error: Line offset ${offset} exceeds file length (${lines.length} lines)`;
  }

  const selectedLines = lines.slice(startIdx, endIdx);
  return formatContentWithLineNumbers(selectedLines, startIdx + 1);
}

/**
 * Perform string replacement with occurrence validation.
 *
 * @param content - Original content
 * @param oldString - String to replace
 * @param newString - Replacement string
 * @param replaceAll - Whether to replace all occurrences
 * @returns Tuple of [new_content, occurrences] on success, or error message string
 *
 * Special case: When both content and oldString are empty, this sets the initial
 * content to newString. This allows editing empty files by treating empty oldString
 * as "set initial content" rather than "replace nothing".
 */
export function performStringReplacement(
  content: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): [string, number] | string {
  // Special case: empty file with empty oldString sets initial content
  if (content === "" && oldString === "") {
    return [newString, 0];
  }

  // Validate that oldString is not empty (for non-empty files)
  if (oldString === "") {
    return "Error: oldString cannot be empty when file has content";
  }

  // Use split to count occurrences (simpler than regex)
  const occurrences = content.split(oldString).length - 1;

  if (occurrences === 0) {
    return `Error: String not found in file: '${oldString}'`;
  }

  if (occurrences > 1 && !replaceAll) {
    return `Error: String '${oldString}' has multiple occurrences (appears ${occurrences} times) in file. Use replace_all=True to replace all instances, or provide a more specific string with surrounding context.`;
  }

  // Python's str.replace() replaces ALL occurrences
  // Use split/join for consistent behavior
  const newContent = content.split(oldString).join(newString);

  return [newContent, occurrences];
}

/**
 * A single exact-string replacement within a multi-edit.
 */
export interface StringReplacement {
  /** String to replace; must be non-empty */
  oldString: string;
  /** String to replace it with */
  newString: string;
  /** Replace every occurrence instead of requiring a unique match */
  replaceAll?: boolean;
}

/**
 * Apply several string replacements to the same content in one step.
 *
 * Every `oldString` is matched against the original `content`, not against
 * the output of earlier replacements, so the order of `replacements` does not
 * matter. The replacements are validated before anything is applied: if any
 * `oldString` is empty, missing, ambiguous (without `replaceAll`), or matches
 * text that overlaps another replacement's match, an error is returned and
 * nothing is replaced.
 *
 * @param content - Original content
 * @param replacements - Replacements to apply
 * @returns Tuple of [new_content, occurrences] on success, or error message string
 */
export function performMultiStringReplacement(
  content: string,
  replacements: StringReplacement[],
): [string, number] | string {
  const matches: { start: number; end: number; replacement: number }[] = [];

  for (let index = 0; index < replacements.length; index += 1) {
    const { oldString, replaceAll = false } = replacements[index];
    if (oldString === "") {
      return "Error: oldString cannot be empty when making multiple edits";
    }

    const starts: number[] = [];
    let position = content.indexOf(oldString);
    while (position !== -1) {
      starts.push(position);
      position = content.indexOf(oldString, position + oldString.length);
    }

    if (starts.length === 0) {
      return `Error: String not found in file: '${oldString}'`;
    }
    if (starts.length > 1 && !replaceAll) {
      return `Error: String '${oldString}' has multiple occurrences (appears ${starts.length} times) in file. Use replace_all=True to replace all instances, or provide a more specific string with surrounding context.`;
    }

    for (const start of starts) {
      matches.push({
        start,
        end: start + oldString.length,
        replacement: index,
      });
    }
  }

  matches.sort((a, b) => a.start - b.start || a.end - b.end);

  for (let index = 1; index < matches.length; index += 1) {
    const previous = matches[index - 1];
    const current = matches[index];
    if (current.start < previous.end) {
      const first = replacements[previous.replacement].oldString;
      const second = replacements[current.replacement].oldString;
      return `Error: Edits overlap: '${first}' and '${second}' match overlapping text in file. Combine them into a single edit.`;
    }
  }

  let newContent = "";
  let cursor = 0;
  for (const match of matches) {
    newContent += content.slice(cursor, match.start);
    newContent += replacements[match.replacement].newString;
    cursor = match.end;
  }
  newContent += content.slice(cursor);

  return [newContent, matches.length];
}

/**
 * Truncate list or string result if it exceeds token limit (rough estimate: 4 chars/token).
 */
export function truncateIfTooLong(
  result: string[] | string,
): string[] | string {
  if (Array.isArray(result)) {
    const totalChars = result.reduce((sum, item) => sum + item.length, 0);
    if (totalChars > TOOL_RESULT_TOKEN_LIMIT * 4) {
      const truncateAt = Math.floor(
        (result.length * TOOL_RESULT_TOKEN_LIMIT * 4) / totalChars,
      );
      return [...result.slice(0, truncateAt), TRUNCATION_GUIDANCE];
    }
    return result;
  }
  // string
  if (result.length > TOOL_RESULT_TOKEN_LIMIT * 4) {
    return (
      result.substring(0, TOOL_RESULT_TOKEN_LIMIT * 4) +
      "\n" +
      TRUNCATION_GUIDANCE
    );
  }
  return result;
}

/**
 * Validate and normalize a directory path.
 *
 * Ensures paths are safe to use by preventing directory traversal attacks
 * and enforcing consistent formatting. All paths are normalized to use
 * forward slashes and start with a leading slash.
 *
 * This function is designed for virtual filesystem paths and rejects
 * Windows absolute paths (e.g., C:/..., F:/...) to maintain consistency
 * and prevent path format ambiguity.
 *
 * @param path - Path to validate
 * @returns Normalized path starting with / and ending with /
 * @throws Error if path is invalid
 *
 * @example
 * ```typescript
 * validatePath("foo/bar")  // Returns: "/foo/bar/"
 * validatePath("/./foo//bar")  // Returns: "/foo/bar/"
 * validatePath("../etc/passwd")  // Throws: Path traversal not allowed
 * validatePath("C:\\Users\\file")  // Throws: Windows absolute paths not supported
 * ```
 */
export function validatePath(path: string | null | undefined): string {
  const pathStr = path || "/";
  if (!pathStr || pathStr.trim() === "") {
    throw new Error("Path cannot be empty");
  }

  let normalized = pathStr.startsWith("/") ? pathStr : "/" + pathStr;

  if (!normalized.endsWith("/")) {
    normalized += "/";
  }

  return normalized;
}

/**
 * Validate and normalize a file path for security.
 *
 * Ensures paths are safe to use by preventing directory traversal attacks
 * and enforcing consistent formatting. All paths are normalized to use
 * forward slashes and start with a leading slash.
 *
 * This function is designed for virtual filesystem paths and rejects
 * Windows absolute paths (e.g., C:/..., F:/...) to maintain consistency
 * and prevent path format ambiguity.
 *
 * @param path - The path to validate and normalize.
 * @param allowedPrefixes - Optional list of allowed path prefixes. If provided,
 *                          the normalized path must start with one of these prefixes.
 * @returns Normalized canonical path starting with `/` and using forward slashes.
 * @throws Error if path contains traversal sequences (`..` or `~`), is a Windows
 *         absolute path (e.g., C:/...), or does not start with an allowed prefix
 *         when `allowedPrefixes` is specified.
 *
 * @example
 * ```typescript
 * validateFilePath("foo/bar")  // Returns: "/foo/bar"
 * validateFilePath("/./foo//bar")  // Returns: "/foo/bar"
 * validateFilePath("../etc/passwd")  // Throws: Path traversal not allowed
 * validateFilePath("C:\\Users\\file.txt")  // Throws: Windows absolute paths not supported
 * validateFilePath("/data/file.txt", ["/data/"])  // Returns: "/data/file.txt"
 * validateFilePath("/etc/file.txt", ["/data/"])  // Throws: Path must start with...
 * ```
 */
export function validateFilePath(
  path: string,
  allowedPrefixes?: string[],
): string {
  // Check for path traversal
  if (path.includes("..") || path.startsWith("~")) {
    throw new Error(`Path traversal not allowed: ${path}`);
  }

  // Reject Windows absolute paths (e.g., C:\..., D:/...)
  // This maintains consistency in virtual filesystem paths
  if (/^[a-zA-Z]:/.test(path)) {
    throw new Error(
      `Windows absolute paths are not supported: ${path}. Please use virtual paths starting with / (e.g., /workspace/file.txt)`,
    );
  }

  // Normalize path separators and remove redundant slashes
  let normalized = path.replace(/\\/g, "/");

  // Remove redundant path components (./foo becomes foo, foo//bar becomes foo/bar)
  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (part === "." || part === "") {
      continue;
    }
    parts.push(part);
  }
  normalized = "/" + parts.join("/");

  // Check allowed prefixes if provided
  if (
    allowedPrefixes &&
    !allowedPrefixes.some((prefix) => normalized.startsWith(prefix))
  ) {
    throw new Error(
      `Path must start with one of ${JSON.stringify(allowedPrefixes)}: ${path}`,
    );
  }

  return normalized;
}

/**
 * Resolve the files under `path` for grep/glob search.
 *
 * If `path` exactly names a file that exists in `files`, only that file is
 * returned (exact match) — this lets grep/glob target a specific file
 * directly instead of only matching directories. Otherwise `path` is treated
 * as a directory and files are filtered by the normalized directory prefix.
 *
 * @returns Filtered files map, or null if `path` is invalid (e.g. whitespace-only).
 */
function filterFilesByPath(
  files: Record<string, FileData>,
  path: string | null | undefined,
): Record<string, FileData> | null {
  const exactPath = path ? (path.startsWith("/") ? path : "/" + path) : "/";
  if (Object.prototype.hasOwnProperty.call(files, exactPath)) {
    return { [exactPath]: files[exactPath] };
  }

  try {
    const normalizedPath = validatePath(path);
    return Object.fromEntries(
      Object.entries(files).filter(([fp]) => fp.startsWith(normalizedPath)),
    );
  } catch {
    return null;
  }
}

/**
 * Search files dict for paths matching glob pattern.
 *
 * @param files - Dictionary of file paths to FileData
 * @param pattern - Glob pattern (e.g., `*.py`, `**\/*.ts`)
 * @param path - Base path to search from. If `path` names an exact file, only
 *               that file is considered.
 * @returns Newline-separated file paths, sorted by modification time (most recent first).
 *          Returns "No files found" if no matches.
 *
 * @example
 * ```typescript
 * const files = {"/src/main.py": FileData(...), "/test.py": FileData(...)};
 * globSearchFiles(files, "*.py", "/");
 * // Returns: "/test.py\n/src/main.py" (sorted by modified_at)
 * ```
 */
export function globSearchFiles(
  files: Record<string, FileData>,
  pattern: string,
  path: string = "/",
): string {
  const filtered = filterFilesByPath(files, path);
  if (filtered === null) {
    return "No files found";
  }
  const normalizedPath = validatePath(path);

  // Respect standard glob semantics:
  // - Patterns without path separators (e.g., "*.py") match only in the current
  //   directory (non-recursive) relative to `path`.
  // - Use "**" explicitly for recursive matching.
  const effectivePattern = pattern;

  const matches: Array<[string, string]> = [];
  for (const [filePath, fileData] of Object.entries(filtered)) {
    let relative = filePath.substring(normalizedPath.length);
    if (relative.startsWith("/")) {
      relative = relative.substring(1);
    }
    if (!relative) {
      const parts = filePath.split("/");
      relative = parts[parts.length - 1] || "";
    }

    if (
      micromatch.isMatch(relative, effectivePattern, {
        dot: true,
        nobrace: false,
      })
    ) {
      matches.push([filePath, fileData.modified_at]);
    }
  }

  matches.sort((a, b) => b[1].localeCompare(a[1])); // Sort by modified_at descending

  if (matches.length === 0) {
    return "No files found";
  }

  return matches.map(([fp]) => fp).join("\n");
}

/**
 * Format grep search results based on output mode.
 *
 * @param results - Dictionary mapping file paths to list of [line_num, line_content] tuples
 * @param outputMode - Output format - "files_with_matches", "content", or "count"
 * @returns Formatted string output
 */
export function formatGrepResults(
  results: Record<string, Array<[number, string]>>,
  outputMode: "files_with_matches" | "content" | "count",
): string {
  if (outputMode === "files_with_matches") {
    return Object.keys(results).sort().join("\n");
  }
  if (outputMode === "count") {
    const lines: string[] = [];
    for (const filePath of Object.keys(results).sort()) {
      const count = results[filePath].length;
      lines.push(`${filePath}: ${count}`);
    }
    return lines.join("\n");
  }
  // content mode
  const lines: string[] = [];
  for (const filePath of Object.keys(results).sort()) {
    lines.push(`${filePath}:`);
    for (const [lineNum, line] of results[filePath]) {
      lines.push(`  ${lineNum}: ${line}`);
    }
  }
  return lines.join("\n");
}

/**
 * Search file contents for literal text pattern.
 *
 * Performs literal text search.
 *
 * @param files - Dictionary of file paths to FileData
 * @param pattern - Literal text to search for
 * @param path - Base path to search from. If `path` names an exact file, only
 *               that file is considered.
 * @param glob - Optional glob pattern to filter files (e.g., "*.py")
 * @param outputMode - Output format - "files_with_matches", "content", or "count"
 * @returns Formatted search results. Returns "No matches found" if no results.
 *
 * @example
 * ```typescript
 * const files = {"/file.py": FileData({content: ["import os", "print('hi')"], ...})};
 * grepSearchFiles(files, "import", "/");
 * // Returns: "/file.py" (with output_mode="files_with_matches")
 * ```
 */
export function grepSearchFiles(
  files: Record<string, FileData>,
  pattern: string,
  path: string | null = null,
  glob: string | null = null,
  outputMode: "files_with_matches" | "content" | "count" = "files_with_matches",
): string {
  let filtered = filterFilesByPath(files, path);
  if (filtered === null) {
    return "No matches found";
  }

  if (glob) {
    filtered = Object.fromEntries(
      Object.entries(filtered).filter(([fp]) =>
        micromatch.isMatch(basename(fp), glob, { dot: true, nobrace: false }),
      ),
    );
  }

  const results: Record<string, Array<[number, string]>> = {};
  for (const [filePath, fileData] of Object.entries(filtered)) {
    const fileDataV2 = migrateToFileDataV2(fileData, filePath);
    if (!isTextMimeType(fileDataV2.mimeType)) {
      continue;
    }

    const content = fileDataToString(fileData);
    const lines = content.split("\n");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNum = i + 1;
      // Simple substring search for literal matching
      if (line.includes(pattern)) {
        if (!results[filePath]) {
          results[filePath] = [];
        }
        results[filePath].push([lineNum, line]);
      }
    }
  }

  if (Object.keys(results).length === 0) {
    return "No matches found";
  }
  return formatGrepResults(results, outputMode);
}

/**
 * Full Unicode case folding, like Python's `str.casefold` (e.g. "ß" and "SS"
 * both fold to "ss").
 */
function foldCase(text: string): string {
  return text.toUpperCase().toLowerCase();
}

/**
 * Build a literal (non-regex) line matcher for `pattern`, case-insensitive
 * when `ignoreCase` is set.
 */
export function literalLineMatcher(
  pattern: string,
  ignoreCase: boolean = false,
): (line: string) => boolean {
  if (!ignoreCase) return (line) => line.includes(pattern);
  const needle = foldCase(pattern);
  return (line) => foldCase(line).includes(needle);
}

/**
 * Return structured grep matches from an in-memory files mapping.
 *
 * Performs literal text search (not regex), case-insensitive when
 * `ignoreCase` is set. Binary files are skipped.
 * If `path` names an exact file, only that file is considered.
 * Returns an empty array when no matches are found or on invalid input.
 */
export function grepMatchesFromFiles(
  files: Record<string, FileData>,
  pattern: string,
  path: string | null = null,
  glob: string | null = null,
  ignoreCase: boolean = false,
): GrepMatch[] {
  const matchesLine = literalLineMatcher(pattern, ignoreCase);
  let filtered = filterFilesByPath(files, path);
  if (filtered === null) {
    return [];
  }

  if (glob) {
    filtered = Object.fromEntries(
      Object.entries(filtered).filter(([fp]) =>
        micromatch.isMatch(basename(fp), glob, { dot: true, nobrace: false }),
      ),
    );
  }

  const matches: GrepMatch[] = [];
  for (const [filePath, fileData] of Object.entries(filtered)) {
    const fileDataV2 = migrateToFileDataV2(fileData, filePath);
    if (!isTextMimeType(fileDataV2.mimeType)) {
      continue;
    }

    const content = fileDataToString(fileData);
    const lines = content.split("\n");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNum = i + 1;
      if (matchesLine(line)) {
        matches.push({ path: filePath, line: lineNum, text: line });
      }
    }
  }

  return matches;
}

/**
 * Group structured matches into the legacy dict form used by formatters.
 */
export function buildGrepResultsDict(
  matches: GrepMatch[],
): Record<string, Array<[number, string]>> {
  const grouped: Record<string, Array<[number, string]>> = {};
  for (const m of matches) {
    if (!grouped[m.path]) {
      grouped[m.path] = [];
    }
    grouped[m.path].push([m.line, m.text]);
  }
  return grouped;
}

/**
 * Format structured grep matches using existing formatting logic.
 */
export function formatGrepMatches(
  matches: GrepMatch[],
  outputMode: "files_with_matches" | "content" | "count",
): string {
  if (matches.length === 0) {
    return "No matches found";
  }
  return formatGrepResults(buildGrepResultsDict(matches), outputMode);
}

/**
 * Determine MIME type from a file path's extension.
 *
 * Defaults to "text/plain" for unknown extensions. Only the known non-text
 * formats above (images, audio, video, PDF/PPT) are treated as binary by
 * {@link isTextMimeType}; everything else reads as text, including source files
 * with uncommon extensions (.properties, .scss, .tf) and extension-less files
 * (Dockerfile, mvnw). This avoids base64-encoding text into document blocks,
 * which the model can't read and which the Anthropic provider rejects with a
 * 400.
 *
 * @param filePath - File path to inspect
 * @returns MIME type string (e.g., "image/png", "text/plain")
 */
export function getMimeType(filePath: string): string {
  const ext = extname(filePath).toLocaleLowerCase();
  return MIME_TYPES[ext] || "text/plain";
}

/**
 * Check whether a MIME type represents text content.
 *
 * @param mimeType - MIME type string to check
 * @returns True if the MIME type is text-based
 */
export function isTextMimeType(mimeType: string): boolean {
  return (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/javascript" ||
    mimeType === "image/svg+xml"
  );
}

/**
 * Type guard to check if FileData is v1 format (content as line array).
 *
 * @param data - FileData to check
 * @returns True if data is FileDataV1
 */
export function isFileDataV1(data: FileData): data is FileDataV1 {
  return Array.isArray(data.content);
}

/**
 * Convert FileData to v2 format, joining v1 line arrays into a single string.
 *
 * If the data is already v2, returns it unchanged.
 *
 * @param data - FileData in either format
 * @returns FileDataV2 with content as string (text) or Uint8Array (binary)
 */
export function migrateToFileDataV2(
  data: FileDataV1 | FileDataV2,
  filePath: string,
): FileDataV2 {
  if (isFileDataV1(data)) {
    return {
      content: data.content.join("\n"),
      mimeType: getMimeType(filePath),
      created_at: data.created_at,
      modified_at: data.modified_at,
    };
  }
  if (!("mimeType" in data) || !data.mimeType) {
    return { ...data, mimeType: getMimeType(filePath) };
  }
  return data;
}

/**
 * Adapt a v1 {@link BackendProtocol} to {@link BackendProtocolV2}.
 *
 * If the backend already implements v2, it is returned as-is.
 * For v1 backends, wraps returns in Result types:
 * - `read()` string returns wrapped in {@link ReadResult}
 * - `readRaw()` FileData returns wrapped in {@link ReadRawResult}
 * - `grep()` returns wrapped in {@link GrepResult}
 * - `ls()` FileInfo[] returns wrapped in {@link LsResult}
 * - `glob()` FileInfo[] returns wrapped in {@link GlobResult}
 *
 * Note: For sandbox instances, use {@link adaptSandboxProtocol} instead.
 *
 * @param backend - Backend instance (v1 or v2)
 * @returns BackendProtocolV2-compatible backend
 */
export function adaptBackendProtocol(
  backend: AnyBackendProtocol,
): BackendProtocolV2 {
  const adapted: BackendProtocolV2 = {
    async ls(path): Promise<LsResult> {
      const result = await ("ls" in backend
        ? (backend as BackendProtocolV2).ls(path)
        : (backend as BackendProtocolV1).lsInfo(path));
      if (Array.isArray(result)) return { files: result };
      return result as LsResult;
    },
    async readRaw(filePath): Promise<ReadRawResult> {
      const result = await backend.readRaw(filePath);
      if ("data" in result || "error" in result) {
        return result as ReadRawResult;
      }
      return { data: migrateToFileDataV2(result as FileData, filePath) };
    },
    async glob(pattern, path): Promise<GlobResult> {
      const result = await ("glob" in backend
        ? (backend as BackendProtocolV2).glob(pattern, path)
        : (backend as BackendProtocolV1).globInfo(pattern, path));
      if (Array.isArray(result)) return { files: result };
      return result as GlobResult;
    },
    write: (filePath, content) => backend.write(filePath, content),
    edit: (filePath, oldString, newString, replaceAll) =>
      backend.edit(filePath, oldString, newString, replaceAll),
    delete: backend.delete?.bind(backend),
    uploadFiles: backend.uploadFiles
      ? (files) => backend.uploadFiles!(files)
      : undefined,
    downloadFiles: backend.downloadFiles
      ? (paths) => backend.downloadFiles!(paths)
      : undefined,
    async read(filePath, offset, limit): Promise<ReadResult> {
      const result = await backend.read(filePath, offset, limit);
      if (typeof result === "string") return { content: result };
      return result as ReadResult;
    },
    async grep(pattern, path, glob, maxCount, options): Promise<GrepResult> {
      const result = await ("grep" in backend
        ? (backend as BackendProtocolV2).grep(
            pattern,
            path,
            glob,
            maxCount,
            options,
          )
        : (backend as BackendProtocolV1).grepRaw(pattern, path, glob));
      if (Array.isArray(result)) {
        return applyGrepMaxCount({ result: { matches: result }, maxCount });
      }
      if (typeof result === "string") return { error: result };
      return result as GrepResult;
    },
  };

  // Adaptation only copies the standard protocol methods, so identity markers
  // that callers duck-type on elsewhere (`CompositeBackend.isInstance`,
  // `StateBackend.isInstance`) would otherwise be silently lost.
  const identityMarkers: Array<
    [key: string, isValid: (value: unknown) => boolean]
  > = [
    ["routePrefixes", Array.isArray],
    ["backendKind", (value) => typeof value === "string"],
    ["supportsGrepIgnoreCase", (value) => value === true],
  ];
  for (const [key, isValid] of identityMarkers) {
    const value = (backend as unknown as Record<string, unknown>)[key];
    if (isValid(value)) {
      Object.defineProperty(adapted, key, {
        value,
        enumerable: true,
        configurable: true,
      });
    }
  }

  // Carry over the internal realpath and pin hooks.
  const realpath = getRealpath(backend);
  if (realpath !== undefined) {
    setRealpath(adapted, realpath);
  }
  const pin = getPin(backend);
  if (pin !== undefined) {
    setPin(adapted, pin);
  }

  // `resolveBackendForPath` (CompositeBackend only) needs a closure rather
  // than a plain copy, since it relies on private state on `backend`.
  const resolveBackendForPath = (
    backend as {
      resolveBackendForPath?: (path: string) => [BackendProtocolV2, string];
    }
  ).resolveBackendForPath;
  if (typeof resolveBackendForPath === "function") {
    Object.defineProperty(adapted, "resolveBackendForPath", {
      value: (path: string) => resolveBackendForPath.call(backend, path),
      enumerable: true,
      configurable: true,
    });
  }

  return adapted;
}

/**
 * Adapt a sandbox backend from v1 to v2 interface.
 *
 * This extends {@link adaptBackendProtocol} to also preserve sandbox-specific
 * properties from {@link SandboxBackendProtocol}: `execute` and `id`.
 *
 * @param sandbox - Sandbox backend (v1 or v2)
 * @returns SandboxBackendProtocolV2-compatible sandbox
 */
export function adaptSandboxProtocol(
  sandbox: AnySandboxProtocol,
): SandboxBackendProtocolV2 {
  // First adapt the backend protocol methods to v2
  const adapted = adaptBackendProtocol(sandbox);

  // Preserve sandbox protocol properties (execute, id)
  // Both SandboxBackendProtocol and SandboxBackendProtocolV2 have these
  (adapted as SandboxBackendProtocolV2).execute = (cmd: string) =>
    sandbox.execute(cmd);
  Object.defineProperty(adapted, "id", {
    value: sandbox.id,
    enumerable: true,
    configurable: true,
  });

  return adapted as SandboxBackendProtocolV2;
}
