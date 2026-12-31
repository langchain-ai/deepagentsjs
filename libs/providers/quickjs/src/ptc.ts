import type { StructuredToolInterface } from "@langchain/core/tools";
import { toCamelCase } from "./utils.js";

export interface PtcCatalog {
  tools: ReadonlyMap<string, StructuredToolInterface>;
  aliases: ReadonlyMap<string, string>;
  listed: ReadonlyMap<string, StructuredToolInterface>;
}

export function createPtcCatalog(
  tools: StructuredToolInterface[],
  deferred: ReadonlySet<string> = new Set(),
): PtcCatalog {
  const canonical = new Map(
    tools.map((tool) => [toCamelCase(tool.name), tool]),
  );
  const aliases = new Map<string, string>();
  const listed = new Map<string, StructuredToolInterface>();
  for (const [name, tool] of canonical) {
    if (!canonical.has(tool.name)) aliases.set(tool.name, name);
    if (tool.extras?.defer_loading !== true && !deferred.has(tool.name)) {
      listed.set(name, tool);
    }
  }
  return { tools: canonical, aliases, listed };
}

export const createToolsNamespace = `
  (call, has, names) => {
    const fn = (name) => (input) => call(name, input);
    return new Proxy({}, {
      get(target, name, receiver) {
        return typeof name === "string" && has(name, 0)
          ? fn(name) : Reflect.get(target, name, receiver);
      },
      has(_, name) {
        return typeof name === "string" && has(name, 0);
      },
      ownKeys: names,
      getOwnPropertyDescriptor(_, name) {
        if (typeof name === "string" && has(name, 1)) {
          return { configurable: true, enumerable: true, value: fn(name) };
        }
      },
      defineProperty: () => false,
      preventExtensions: () => false,
    });
  }
`;
