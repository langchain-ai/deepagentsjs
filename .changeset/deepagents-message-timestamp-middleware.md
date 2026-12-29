---
"deepagents": minor
---

Add `createMessageTimestampMiddleware` and enable it by default in `createDeepAgent` (main agents and subagents) to stamp UTC ISO-8601 timestamps on messages and prepend `<turn_context>` tags onto `HumanMessage` prompt copies without mutating stored state.
