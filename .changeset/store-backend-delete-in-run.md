---
"deepagents": patch
---

`StoreBackend.delete` deletes one key at a time with `store.delete`, so it works inside a graph run, where the store is an `AsyncBatchedStore` without `batch`. Before, every delete in a run returned an error and left the file in place.
