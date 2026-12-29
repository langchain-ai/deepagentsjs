---
"deepagents": minor
---

Add `createMessageTimestampMiddleware` as opt-in middleware for agents and subagents. It stamps `response_metadata.created_at` with UTC ISO 8601 strings on new human messages, model replies, and tool results and prepends `<turn_context>` tags to human prompt copies without changing stored message content.
