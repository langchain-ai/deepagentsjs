---
"deepagents": patch
---

Offloaded media keeps its `deepagents_blob` digest in the content block's `metadata` instead of a top-level key. References written by earlier versions still load.
