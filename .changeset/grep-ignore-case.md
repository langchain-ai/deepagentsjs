---
"deepagents": patch
---

Add an `ignore_case` option to the `grep` tool for case-insensitive literal search. Backends take it as `grep(pattern, path, glob, maxCount, { ignoreCase })` and declare support with `supportsGrepIgnoreCase`. Every built-in backend supports it. The tool offers `ignore_case` only when its backend supports it, and `CompositeBackend` forwards it only to routes that do; other searches stay case-sensitive. A `BaseSandbox` subclass that overrides `grep` has to handle `options.ignoreCase` and override `supportsGrepIgnoreCase` to opt in.
