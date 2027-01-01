---
"deepagents": patch
---

The `execute` tool now includes the command exit code in the `ToolMessage` artifact (`artifact.exitCode`), so UIs and middleware can detect a non-zero exit without parsing the model-facing text. The message status stays `"success"` for non-zero exits, since commands such as `grep` use them for non-error outcomes.
