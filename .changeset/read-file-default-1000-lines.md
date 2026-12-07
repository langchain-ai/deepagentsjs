---
"deepagents": patch
---

`read_file` now reads up to 1000 lines by default instead of 100, matching Python. Explicit `offset`/`limit` still apply, and the skills prompt no longer tells the model to pass `limit=1000`.
