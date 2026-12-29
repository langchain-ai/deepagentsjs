---
"deepagents": minor
---

Add `createMessageTimestampMiddleware` and enable it by default in `createDeepAgent` (main agents and subagents) to stamp `response_metadata.created_at` with UTC ISO 8601 strings on new human messages, model replies, and tool results and prepend `<turn_context>` tags onto `HumanMessage` prompt copies without mutating stored state.
