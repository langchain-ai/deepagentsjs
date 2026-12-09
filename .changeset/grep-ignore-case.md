---
"deepagents": minor
"@langchain/node-vfs": patch
---

Add an `ignore_case` option to the `grep` tool for case-insensitive literal search. Backends take it as `grep(pattern, path, glob, maxCount, { ignoreCase })` and declare support with `supportsGrepIgnoreCase`. Every built-in backend supports it, and the tool returns an error when it's requested on a backend that doesn't. Long lines are clipped around the match regardless of its case.
