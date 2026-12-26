# @langchain/quickjs

Sandboxed JavaScript/TypeScript REPL for [deepagents](https://github.com/langchain-ai/deepagentsjs), powered by [QuickJS-NG](https://github.com/quickjs-ng/quickjs) through [QuickJS-Emscripten](https://github.com/justjake/quickjs-emscripten)

[![npm version](https://img.shields.io/npm/v/@langchain/quickjs.svg)](https://www.npmjs.com/package/@langchain/quickjs)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Installation

```bash
npm install @langchain/quickjs deepagents
```

## Quick Start

```typescript
import { createDeepAgent } from "deepagents";
import { createQuickJSMiddleware } from "@langchain/quickjs";

const agent = createDeepAgent({
  model: "claude-sonnet-5-5",
  middleware: [createQuickJSMiddleware()],
});

const result = await agent.invoke({
  messages: [
    { role: "user", content: "Calculate the first 20 Fibonacci numbers" },
  ],
});
```

The agent now has a `js_eval` tool. It can write and execute JavaScript/TypeScript in a sandboxed REPL where variables persist across calls:

```typescript
// Call 1: the agent writes
var fibs = [0, 1];
for (let i = 2; i < 20; i++) fibs.push(fibs[i - 1] + fibs[i - 2]);
console.log(fibs);

// Call 2: state persists — `fibs` is still available
console.log(`Sum: ${fibs.reduce((a, b) => a + b, 0)}`);
```

## Features

### WASM Sandbox

All code runs inside a QuickJS WASM interpreter. There is no `require`, no `import`, no `fetch`, and no built-in filesystem access. Use your agent's normal file tools for file reads that need filesystem permissions or approvals.

### TypeScript Support

LLMs naturally produce TypeScript. An AST-based transform pipeline strips type annotations, interfaces, and generics before evaluation — the model doesn't need to write pure JavaScript.

### Return an inline image

If your REPL code already has an image as base64, return it as the final expression. The model receives an image block rather than a string containing the base64. You can also return an array of image blocks and strings to include labels or captions.

```typescript
["Preview", { type: "image", base64, mime_type: "image/png" }];
```

The LangChain form `{ type: "image", data: base64, mimeType: "image/png" }` also works. Your model must support images in tool messages. This feature does not read images from a path, and images are returned inline.

### Programmatic Tool Calling (PTC)

Any agent tool can be exposed inside the REPL as a typed async function. Instead of the LLM emitting tool calls one at a time, it writes code that calls tools directly — loops, conditionals, parallel execution, and result transformation all happen in code:

```typescript
const agent = createDeepAgent({
  model: "claude-sonnet-5-5",
  middleware: [
    createQuickJSMiddleware({
      ptc: true, // expose all agent tools inside the REPL
    }),
  ],
});
```

Inside the REPL, the agent can then write:

```typescript
const urls = ["/users", "/orders", "/products"];
const results = await Promise.all(
  urls.map((u) => tools.httpRequest({ url: "https://api.example.com" + u })),
);
const parsed = results.map((r) => JSON.parse(r));
console.log(`Users: ${parsed[0].length}, Orders: ${parsed[1].length}`);
```

PTC configuration is progressive:

| Value                   | Behavior                            |
| ----------------------- | ----------------------------------- |
| `false`                 | Disabled (default)                  |
| `true`                  | All agent tools except VFS builtins |
| `string[]`              | Only these tools                    |
| `{ include: string[] }` | Only these tools                    |
| `{ exclude: string[] }` | All tools except these              |

### Recursive Language Model (RLM)

When the agent has subagents configured, a `task()` global is available inside
the REPL (no PTC needed), so the agent can spawn sub-agents in parallel from
within the REPL:

```typescript
const agent = createDeepAgent({
  model: "claude-sonnet-5-5",
  subagents: [
    {
      name: "general-purpose",
      description: "Research agent",
      systemPrompt: "...",
    },
  ],
  middleware: [createQuickJSMiddleware()],
});
```

The agent then writes code like:

```typescript
const topics = ["quantum computing", "fusion energy", "CRISPR"];
const results = await Promise.all(
  topics.map((topic) =>
    task({
      description: `Research ${topic} in depth`,
      subagentType: "general-purpose",
    }),
  ),
);
// Aggregate and return the report from the eval; the agent then writes it to a
// file with its own write_file tool.
const report = topics.map((t, i) => `## ${t}\n${results[i]}`).join("\n\n");
report;
```

> `task` cannot be exposed via `ptc` — it is reserved for the `task()` global,
> so passing `ptc: ["task"]` throws.

## API

### `createQuickJSMiddleware(options?)`

Creates a middleware that adds the `js_eval` tool to your agent.

```typescript
interface QuickJSMiddlewareOptions {
  ptc?: boolean | string[] | { include: string[] } | { exclude: string[] }; // PTC config
  memoryLimitBytes?: number; // Default: 50MB
  maxStackSizeBytes?: number; // Default: 320KB
  executionTimeoutMs?: number | null; // Default: 5s of JS execution; awaiting tools.* / task() is not counted (null to disable)
  systemPrompt?: string | null; // Override the built-in REPL system prompt
}
```

### `ReplSession`

The underlying session class. Usually you don't interact with this directly — the middleware manages sessions per thread.

```typescript
ReplSession.getOrCreate(id, options?)  // Get or create a session
ReplSession.get(id)                    // Look up existing session
session.eval(code, timeoutMs)          // Execute code
session.toJSON() / ReplSession.fromJSON(data)  // Serialization
```

## License

MIT — see [LICENSE](./LICENSE).
