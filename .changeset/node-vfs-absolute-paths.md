---
"@langchain/node-vfs": patch
---

`VfsBackend` returns absolute paths from `ls`, `grep` and `glob` (`/src/index.js` instead of `src/index.js`), so filesystem permission rules apply to them. It no longer accepts its internal `/workspace` directory as a path prefix: `/workspace/x` is now a file under `/workspace`, not `/x`.
