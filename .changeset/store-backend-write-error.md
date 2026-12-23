---
"deepagents": patch
---

`StoreBackend.write` and `StoreBackend.edit` return `{ error }` when the store fails, as `BackendProtocol` documents, instead of throwing. Large tool result eviction now tells the model the result could not be saved, instead of failing the tool call.
