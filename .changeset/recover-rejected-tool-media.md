---
"deepagents": patch
---

When the model provider rejects media in a recent tool result, retry without the media while keeping any text. This now works for custom tools as well as `read_file`.
