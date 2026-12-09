---
"deepagents": minor
"@langchain/node-vfs": patch
---

Add an `ignore_case` option to the `grep` tool for case-insensitive literal search. Backends take it as `grep(pattern, path, glob, maxCount, { ignoreCase })` and declare support with `supportsGrepIgnoreCase`. Every built-in backend supports it. A `BaseSandbox` subclass that overrides `grep` has to handle `options.ignoreCase` and override `supportsGrepIgnoreCase` to opt in. The tool returns an error when `ignore_case` is requested on a backend that doesn't support it. Long lines are clipped around the match regardless of its case.
