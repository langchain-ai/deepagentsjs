---
"deepagents": patch
---

Preserve structured responses (`providerStrategy` and `toolStrategy`) when `SummarizationMiddleware` summarizes a turn instead of overwriting them with a state-update `Command`. Matching `FilesystemMiddleware` and `SkillsMiddleware`, summarization state (`_summarizationEvent` and `_summarizationSessionId`) is not persisted on that structured-output turn.
