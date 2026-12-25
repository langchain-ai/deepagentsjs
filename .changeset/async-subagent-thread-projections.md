---
"deepagents": patch
---

Read async subagent status and the last message using thread search projections instead of downloading full thread state on every poll. Parent notifications also read only thread status. Fall back to fetching the full thread when search hides it or the server does not support message extraction.
