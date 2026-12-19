import { compile } from "json-schema-to-typescript";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import dedent from "dedent";
import type { ReplResult } from "./types.js";

/**
 * Convert a snake_case or kebab-case string to camelCase.
 */
export function toCamelCase(name: string): string {
  return name.replace(/[-_]([a-z])/g, (_, c) => c.toUpperCase());
}

/**
 * Recursively collect all string values from an object, array, or primitive.
 */
export function collectStrings(obj: unknown): string[] {
  const result: string[] = [];
  function walk(val: unknown) {
    if (typeof val === "string") {
      result.push(val);
    } else if (Array.isArray(val)) {
      for (const item of val) walk(item);
    } else if (typeof val === "object" && val !== null) {
      for (const v of Object.values(val)) walk(v);
    }
  }
  walk(obj);
  return result;
}

/**
 * Cut text to `limit` characters, ending in a `[truncated N chars]` marker.
 */
export function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const lastCodePoint = text.codePointAt(limit - 1);
  const end =
    lastCodePoint !== undefined && lastCodePoint > 0xffff ? limit - 1 : limit;
  return `${text.slice(0, end)}\n[truncated ${text.length - end} chars]`;
}

/**
 * Format the result of a REPL evaluation for the agent.
 */
export function formatReplResult(
  result: ReplResult,
  maxResultChars = Infinity,
): string {
  const parts: string[] = [];
  const limit = Math.max(0, Math.floor(maxResultChars));

  if (result.logs.length > 0) {
    parts.push(result.logs.join("\n"));
  }
  if (result.logsDroppedChars > 0) {
    parts.push(`[truncated ${result.logsDroppedChars} chars]`);
  }

  if (result.ok) {
    if (result.value !== undefined) {
      const formatted =
        typeof result.value === "string"
          ? result.value
          : (JSON.stringify(result.value, null, 2) ?? "undefined");
      parts.push(`→ ${truncateText(formatted, limit)}`);
    }
  } else if (result.error) {
    const errName = result.error.name || "Error";
    const errMsg = result.error.message || "Unknown error";
    const errorText = `${errName}: ${errMsg}`;
    const stack = result.error.stack;
    parts.push(
      truncateText(stack ? `${errorText}\n${stack}` : errorText, limit),
    );
  }

  return parts.join("\n") || "(no output)";
}

export function safeToJsonSchema(
  schema: unknown,
): Record<string, unknown> | undefined {
  try {
    return toJsonSchema(schema as Parameters<typeof toJsonSchema>[0]) as Record<
      string,
      unknown
    >;
  } catch {
    return undefined;
  }
}

async function schemaToInterface(
  jsonSchema: Record<string, unknown>,
  interfaceName: string,
): Promise<string> {
  const compiled = await compile(
    { ...jsonSchema, additionalProperties: false },
    interfaceName,
    { bannerComment: "", additionalProperties: false },
  );
  return compiled.replace(/^export /, "").trimEnd();
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export async function toolToTypeSignature(
  name: string,
  description: string,
  jsonSchema: Record<string, unknown> | undefined,
): Promise<string> {
  const inputType = `${capitalize(name)}Input`;

  if (!jsonSchema || !jsonSchema.properties) {
    return dedent`
      /**
       * ${description}
       */
      async tools.${name}(input: Record<string, unknown>): Promise<string>
    `;
  }

  const iface = await schemaToInterface(jsonSchema, inputType);
  return dedent`
    ${iface}

    /**
     * ${description}
     */
    async tools.${name}(input: ${inputType}): Promise<string>
  `;
}
