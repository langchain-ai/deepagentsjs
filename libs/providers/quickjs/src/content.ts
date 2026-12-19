import type { ReplResult } from "./types.js";
import { formatReplResult, truncateText } from "./utils.js";

type EvalImage = { type: "image"; mimeType: string; data: string };
type EvalContent = EvalImage | { type: "text"; text: string };

function inlineImage(value: unknown): EvalImage | undefined {
  if (typeof value !== "object" || value === null) return;
  const { type, base64, mime_type, data, mimeType } = value as Record<
    string,
    unknown
  >;
  if (type !== "image") return;
  const mime = mimeType ?? mime_type;
  const payload = data ?? base64;
  if (
    typeof mime !== "string" ||
    !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(mime) ||
    typeof payload !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
  ) {
    return;
  }
  return { type: "image", mimeType: mime, data: payload };
}

/** Return blocks for inline images without changing ordinary REPL formatting. */
export function formatEvalToolResult(
  result: ReplResult,
  maxResultChars?: number,
): string | EvalContent[] {
  if (!result.ok) return formatReplResult(result, maxResultChars);
  const items = Array.isArray(result.value) ? result.value : [result.value];
  const blocks: EvalContent[] = [];
  let hasImage = false;
  // Captions share one cap, like a returned value; image data is not capped.
  let captionChars = Math.max(0, Math.floor(maxResultChars ?? Infinity));
  for (const item of items) {
    if (typeof item === "string") {
      blocks.push({ type: "text", text: truncateText(item, captionChars) });
      captionChars = Math.max(0, captionChars - item.length);
    } else {
      const image = inlineImage(item);
      if (!image) return formatReplResult(result, maxResultChars);
      blocks.push(image);
      hasImage = true;
    }
  }
  if (!hasImage) return formatReplResult(result, maxResultChars);
  if (result.logs.length > 0 || result.logsDroppedChars > 0) {
    blocks.unshift({
      type: "text",
      text: formatReplResult({ ...result, value: undefined }, maxResultChars),
    });
  }
  return blocks;
}
