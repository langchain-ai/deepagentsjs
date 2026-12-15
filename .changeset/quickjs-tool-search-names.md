---
"@langchain/quickjs": patch
---

Allow QuickJS code to call PTC tools by their original names from tool search or by their camelCase names. Refresh the tool catalog on each model call and leave tools flagged `defer_loading` out of the prompt and `Object.keys(tools)` without disabling calls to them.
