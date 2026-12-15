---
"deepagents": patch
"@langchain/node-vfs": patch
"@langchain/sandbox-standard-tests": patch
---

Apply `read` permission rules to every `ls`, `glob` and `grep` result. Results whose path is not absolute are now dropped when permission rules are configured, instead of being returned unchecked.

Backends now return absolute paths from these operations:

- `VfsBackend` returns absolute paths from `ls`, `grep` and `glob` (`/src/index.js` instead of `src/index.js`), and no longer accepts its internal `/workspace` directory as a path prefix: `/workspace/x` is now a file under `/workspace`, not `/x`.
- `BaseSandbox.glob` (Daytona, Modal, Deno, LangSmith sandboxes) returns absolute paths instead of paths relative to the search directory.
- `LocalShellBackend` returns `glob` paths from the root instead of the search directory in virtual mode, and absolute `ls` and `glob` paths in non-virtual mode.

The sandbox standard `glob` tests now expect absolute paths.
