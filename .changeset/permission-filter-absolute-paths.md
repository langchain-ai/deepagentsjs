---
"deepagents": patch
---

Apply `read` permission rules to every `ls`, `glob` and `grep` result: when permission rules are configured, results whose path is not absolute are dropped instead of returned unchecked. `BaseSandbox.glob` (Daytona, Modal, Deno, LangSmith sandboxes) now returns absolute paths instead of paths relative to the search directory. `LocalShellBackend` returns `glob` paths from the root instead of the search directory in virtual mode, and absolute `ls` and `glob` paths in non-virtual mode.
