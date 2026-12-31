---
"deepagents-acp": patch
---

Bind the ACP `sessionId` per prompt so file reads and writes from concurrent sessions on a shared `ACPFilesystemBackend` are no longer routed to the wrong session.
