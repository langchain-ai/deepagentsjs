---
"deepagents": patch
---

feat(deepagents): stream summarization progress as custom events

`SummarizationMiddleware` now writes `{ type: "summarization_started" }` and
`{ type: "summarization_finished", cutoffIndex, filePath }` to the graph's
custom stream, so a UI streaming with `streamMode: "custom"` can show a
compaction indicator while a long thread is summarized.
