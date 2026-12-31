/**
 * Content-addressed offload of binary `read_file` and inline `HumanMessage`
 * blocks to the backend.
 *
 * Binary blocks are written to `/blobs/<sha256>` and replaced in state with a
 * reference in the block's `metadata`, under `deepagents_blob`. Model requests
 * are rehydrated from the backend (or a per-run cache), so checkpoints never
 * carry the base64 payload.
 */

import { createHash } from "node:crypto";
import { Command } from "@langchain/langgraph";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "langchain";
import type {
  AnyBackendProtocol,
  FileDownloadResponse,
  FileUploadResponse,
} from "../backends/protocol.js";

/**
 * Key in a content block's `metadata` holding the SHA-256 digest of an
 * offloaded payload. Stubs written before references moved to `metadata` hold
 * it at the top level of the block; both are read.
 */
export const BLOB_REF_KEY = "deepagents_blob";

const METADATA_KEY = "metadata";

const MISSING_BLOB_TEXT =
  "[Binary content from an earlier read_file call is no longer available. Re-read the file if you still need it.]";

const DIGEST_RE = /^[0-9a-f]{64}$/;

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

const IMAGE_DATA_URL_PREFIX_RE = /^data:image\/[\w.+-]+;base64,/i;

type Block = Record<string, unknown> & { type: string };

/** Whether `reference` is a well-formed digest string. */
function isDigest(reference: unknown): reference is string {
  return typeof reference === "string" && DIGEST_RE.test(reference);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function withRef(block: Block, digest: string): Block {
  const metadata = isRecord(block[METADATA_KEY]) ? block[METADATA_KEY] : {};
  return { ...block, [METADATA_KEY]: { ...metadata, [BLOB_REF_KEY]: digest } };
}

/** The record holding a block's blob reference: its `metadata`, or the block itself for a legacy stub. */
function refHolder(block: unknown): Record<string, unknown> | undefined {
  if (!isRecord(block)) return undefined;
  const metadata = block[METADATA_KEY];
  if (isRecord(metadata) && BLOB_REF_KEY in metadata) return metadata;
  return BLOB_REF_KEY in block ? block : undefined;
}

/** `block` without its blob reference, dropping `metadata` when nothing else is left in it. */
function withoutRef(block: Block): Block {
  const { [BLOB_REF_KEY]: _ref, [METADATA_KEY]: metadata, ...rest } = block;
  if (!isRecord(metadata)) {
    return metadata === undefined
      ? rest
      : { ...rest, [METADATA_KEY]: metadata };
  }
  const { [BLOB_REF_KEY]: _nested, ...kept } = metadata;
  return Object.keys(kept).length > 0
    ? { ...rest, [METADATA_KEY]: kept }
    : rest;
}

function isValidBase64(value: string): boolean {
  return value.length > 0 && value.length % 4 === 0 && BASE64_RE.test(value);
}

function imageDataUrl(
  block: Block,
): { header: string; payload: string } | undefined {
  if (block.type !== "image_url") return;
  const image = block.image_url;
  const url = isRecord(image) ? image.url : image;
  if (typeof url !== "string") return;
  const header = IMAGE_DATA_URL_PREFIX_RE.exec(url)?.[0];
  return header === undefined
    ? undefined
    : { header, payload: url.slice(header.length) };
}

/** Replace only the URL so providers still see the original raw block shape and detail. */
function withImageUrl(block: Block, url: string): Block {
  const image = block.image_url;
  return { ...block, image_url: isRecord(image) ? { ...image, url } : url };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const DEFAULT_BLOB_CACHE_BYTES = 256 * 1024 * 1024;

/**
 * Content-addressed cache of base64 payloads, bounded by total payload size
 * (LRU-evicted past the bound). Safe to share across threads — every key is
 * a SHA-256 digest of its own value, so a hit is only reachable by a caller
 * who already has that exact reference, and an eviction just forces a
 * re-fetch from the backend, never a wrong result.
 */
export class BlobCache extends Map<string, string> {
  private readonly maxBytes: number;

  private totalBytes = 0;

  constructor(maxBytes: number = DEFAULT_BLOB_CACHE_BYTES) {
    super();
    this.maxBytes = maxBytes;
  }

  /** Returns the cached payload for `digest`, marking it most recently used. */
  override get(digest: string): string | undefined {
    const payload = super.get(digest);
    if (payload === undefined) return undefined;
    super.delete(digest);
    super.set(digest, payload);
    return payload;
  }

  /** Caches `payload`, evicting least-recently-used entries past the size bound. */
  override set(digest: string, payload: string): this {
    if (payload.length > this.maxBytes) return this;
    const previous = super.get(digest);
    if (previous !== undefined) {
      this.totalBytes -= previous.length;
      super.delete(digest);
    }
    super.set(digest, payload);
    this.totalBytes += payload.length;
    while (this.totalBytes > this.maxBytes) {
      const oldestDigest = this.keys().next().value;
      if (oldestDigest === undefined) break;
      const oldest = super.get(oldestDigest);
      super.delete(oldestDigest);
      this.totalBytes -= oldest?.length ?? 0;
    }
    return this;
  }
}

function blobPath(prefix: string, digest: string): string {
  return `${prefix}/${digest}`;
}

function contentBlocks(message: unknown): Block[] | null {
  const content = (message as { content?: unknown } | null)?.content;
  return Array.isArray(content) ? (content as Block[]) : null;
}

/** Map each inline base64 payload found in `messages` to its digest and decoded bytes. */
function pendingBlobs(
  messages: readonly unknown[],
): Map<string, { digest: string; raw: Uint8Array }> {
  const pending = new Map<string, { digest: string; raw: Uint8Array }>();
  for (const message of messages) {
    const blocks = contentBlocks(message);
    if (!blocks) continue;
    for (const block of blocks) {
      if (block == null || typeof block !== "object") continue;
      const payload = imageDataUrl(block)?.payload ?? block.data;
      if (
        typeof payload !== "string" ||
        pending.has(payload) ||
        !isValidBase64(payload)
      )
        continue;
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(Buffer.from(payload, "base64"));
      } catch {
        continue;
      }
      pending.set(payload, { digest: sha256Hex(raw), raw });
    }
  }
  return pending;
}

/** Replace payloads found in `digests` with blob references; returns `messages` unchanged if nothing matched. */
function stubMessages(
  messages: readonly unknown[],
  digests: Map<string, string>,
): unknown[] {
  return messages.map((message) => {
    const blocks = contentBlocks(message);
    if (!blocks) return message;

    let changed = false;
    const newContent = blocks.map((block) => {
      if (!isRecord(block)) return block;
      const image = imageDataUrl(block);
      if (image) {
        const digest = digests.get(image.payload);
        if (digest === undefined) return block;
        changed = true;
        return withRef(withImageUrl(block, image.header), digest);
      }
      const digest =
        typeof block.data === "string" ? digests.get(block.data) : undefined;
      if (digest === undefined) return block;
      changed = true;
      const { data: _data, ...rest } = block;
      return withRef(rest, digest);
    });
    if (!changed) return message;

    return withContent(message, newContent);
  });
}

/**
 * Upload inline binary payloads found in `messages` and return messages carrying blob
 * references instead. Payloads that fail to upload stay inline — offload is best-effort.
 */
export async function offloadMessages(
  messages: readonly unknown[],
  backend: AnyBackendProtocol,
  prefix: string,
  cache: Map<string, string>,
): Promise<unknown[]> {
  const pending = pendingBlobs(messages);
  if (pending.size === 0) return [...messages];
  if (typeof backend.uploadFiles !== "function") {
    // oxlint-disable-next-line no-console
    console.warn(
      "Backend does not support uploadFiles; binary read_file content stays inline",
    );
    return [...messages];
  }

  const entries = [...pending.entries()];
  let responses: FileUploadResponse[];
  try {
    responses = await backend.uploadFiles(
      entries.map(([, { digest, raw }]) => [blobPath(prefix, digest), raw]),
    );
  } catch (error) {
    // oxlint-disable-next-line no-console
    console.warn(
      "Failed to offload binary read_file content; keeping it inline",
      error,
    );
    return [...messages];
  }

  const digests = new Map<string, string>();
  entries.forEach(([payload, { digest }], index) => {
    if (responses[index]?.error == null) {
      digests.set(payload, digest);
      cache.set(digest, payload);
    }
  });
  return stubMessages(messages, digests);
}

/** Apply `offloadMessages` to a tool result (a `ToolMessage`, or a `Command`-shaped update). */
export async function offloadToolResult(
  result: unknown,
  backend: AnyBackendProtocol,
  prefix: string,
  cache: Map<string, string>,
): Promise<unknown> {
  if (ToolMessage.isInstance(result)) {
    return (await offloadMessages([result], backend, prefix, cache))[0];
  }
  const update = (result as { update?: unknown } | null)?.update as
    | { messages?: unknown }
    | undefined;
  if (update && Array.isArray(update.messages)) {
    const messages = await offloadMessages(
      update.messages,
      backend,
      prefix,
      cache,
    );
    return new Command({
      ...(result as Record<string, unknown>),
      update: { ...update, messages },
    });
  }
  return result;
}

/** Return `HumanMessage`s with ids after the last `AIMessage`, preferring a version already queued in `pending`. */
function humanCandidates({
  stateMessages,
  pending,
}: {
  stateMessages: readonly unknown[];
  pending: readonly unknown[];
}): unknown[] {
  let lastAiIndex = -1;
  stateMessages.forEach((message, index) => {
    if (AIMessage.isInstance(message)) lastAiIndex = index;
  });

  const queued = new Map<string, unknown>();
  for (const message of pending) {
    const id = (message as { id?: unknown } | null)?.id;
    if (typeof id === "string") queued.set(id, message);
  }

  const candidates: unknown[] = [];
  for (const message of stateMessages.slice(lastAiIndex + 1)) {
    if (!HumanMessage.isInstance(message) || typeof message.id !== "string")
      continue;
    candidates.push(queued.get(message.id) ?? message);
  }
  return candidates;
}

function mergeReplacements({
  pending,
  offloaded,
  candidates,
}: {
  pending: readonly unknown[];
  offloaded: readonly unknown[];
  candidates: readonly unknown[];
}): unknown[] {
  const replaced = offloaded.filter(
    (next, index) => next !== candidates[index],
  );
  const replacedIds = new Set(
    replaced.map((message) => (message as { id?: unknown } | null)?.id),
  );
  return [
    ...pending.filter(
      (message) => !replacedIds.has((message as { id?: unknown } | null)?.id),
    ),
    ...replaced,
  ];
}

/** Return `pending` plus stubbed replacements for `HumanMessage`s in state carrying inline media. */
export async function offloadHumanMessages(
  {
    stateMessages,
    pending,
  }: { stateMessages: readonly unknown[]; pending: readonly unknown[] },
  backend: AnyBackendProtocol,
  prefix: string,
  cache: Map<string, string>,
): Promise<unknown[]> {
  const candidates = humanCandidates({ stateMessages, pending });
  if (candidates.length === 0) return [...pending];
  const offloaded = await offloadMessages(candidates, backend, prefix, cache);
  return mergeReplacements({ pending, offloaded, candidates });
}

/** Collect every well-formed `deepagents_blob` digest referenced in `messages`, deduplicated. */
function referencedDigests(messages: readonly unknown[]): string[] {
  const digests = new Set<string>();
  for (const message of messages) {
    const blocks = contentBlocks(message);
    if (!blocks) continue;
    for (const block of blocks) {
      const ref = refHolder(block)?.[BLOB_REF_KEY];
      if (isDigest(ref)) digests.add(ref);
    }
  }
  return [...digests];
}

function cachedPayloads(
  digests: readonly string[],
  cache: Map<string, string>,
): { payloads: Map<string, string>; missing: string[] } {
  const payloads = new Map<string, string>();
  const missing: string[] = [];
  for (const digest of digests) {
    const payload = cache.get(digest);
    if (payload !== undefined) {
      payloads.set(digest, payload);
    } else {
      missing.push(digest);
    }
  }
  return { payloads, missing };
}

/** Verify each downloaded blob's integrity before trusting it — blobs live on an agent-writable backend. */
function acceptDownloads(
  missing: readonly string[],
  responses: readonly FileDownloadResponse[],
  payloads: Map<string, string>,
  cache: Map<string, string>,
): void {
  missing.forEach((digest, index) => {
    const response = responses[index];
    if (!response || response.error != null || response.content == null) return;
    if (sha256Hex(response.content) !== digest) return;
    const payload = Buffer.from(response.content).toString("base64");
    cache.set(digest, payload);
    payloads.set(digest, payload);
  });
}

function messageHasRefs(message: unknown): boolean {
  const blocks = contentBlocks(message);
  return (
    blocks != null && blocks.some((block) => refHolder(block) !== undefined)
  );
}

function withContent(message: unknown, content: unknown): unknown {
  if (ToolMessage.isInstance(message)) {
    return new ToolMessage({
      content: content as never,
      tool_call_id: message.tool_call_id,
      name: message.name,
      id: message.id,
      artifact: message.artifact,
      status: message.status,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
      metadata: message.metadata,
    });
  }
  if (HumanMessage.isInstance(message)) {
    return new HumanMessage({
      content: content as never,
      id: message.id,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
    });
  }
  if (AIMessage.isInstance(message)) {
    return new AIMessage({
      content: content as never,
      id: message.id,
      tool_calls: message.tool_calls,
      invalid_tool_calls: message.invalid_tool_calls,
      usage_metadata: message.usage_metadata,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
    });
  }
  if (SystemMessage.isInstance(message)) {
    return new SystemMessage({
      content: content as never,
      id: message.id,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
    });
  }
  // oxlint-disable-next-line no-console
  console.warn(
    `blobOffload: left a blob reference unresolved on an unsupported message type (${(message as { constructor?: { name?: string } })?.constructor?.name})`,
  );
  return message;
}

/** Restore base64 payloads for blob references; a reference with no matching payload becomes a text notice. */
function restorePayloads(
  messages: readonly unknown[],
  payloads: Map<string, string>,
): unknown[] {
  const hydrate = (block: Block): unknown => {
    const holder = refHolder(block);
    if (holder === undefined) return block;
    const ref = holder[BLOB_REF_KEY];
    // Validate before use as a Map key — an unhashable shape degrades to the
    // missing-blob notice below rather than throwing.
    const payload = isDigest(ref) ? payloads.get(ref) : undefined;
    if (payload === undefined) {
      return { type: "text", text: MISSING_BLOB_TEXT };
    }
    const restored = withoutRef(block);
    const image = imageDataUrl(restored);
    if (image?.payload === "")
      return withImageUrl(restored, image.header + payload);
    return { ...restored, data: payload };
  };

  return messages.map((message) => {
    if (!messageHasRefs(message)) return message;
    const blocks = contentBlocks(message) ?? [];
    return withContent(message, blocks.map(hydrate));
  });
}

/**
 * Restore base64 payloads for blob references ahead of a model call.
 *
 * Only the returned array is used for the request — callers must not persist
 * the result back into state, or the checkpoint-size benefit of offloading is
 * lost the next time state is saved.
 */
export async function hydrateMessages(
  messages: readonly unknown[],
  backend: AnyBackendProtocol,
  prefix: string,
  cache: Map<string, string>,
): Promise<unknown[]> {
  if (!messages.some(messageHasRefs)) return [...messages];

  const { payloads, missing } = cachedPayloads(
    referencedDigests(messages),
    cache,
  );
  if (missing.length > 0) {
    if (typeof backend.downloadFiles !== "function") {
      // oxlint-disable-next-line no-console
      console.warn(
        "Backend does not support downloadFiles; offloaded read_file content is unavailable",
      );
    } else {
      let responses: FileDownloadResponse[] = [];
      try {
        responses = await backend.downloadFiles(
          missing.map((digest) => blobPath(prefix, digest)),
        );
      } catch (error) {
        // oxlint-disable-next-line no-console
        console.warn("Failed to load offloaded read_file content", error);
      }
      acceptDownloads(missing, responses, payloads, cache);
    }
  }
  return restorePayloads(messages, payloads);
}

/**
 * Replace each blob reference in `messages` with a notice that the content is
 * unavailable, for an agent that can't load blobs, so the model still accepts
 * the request.
 */
export function withoutBlobRefs<T extends readonly unknown[]>(messages: T): T {
  return messages.some(messageHasRefs)
    ? (restorePayloads(messages, new Map()) as unknown as T)
    : messages;
}
