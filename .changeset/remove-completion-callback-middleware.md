---
"deepagents": minor
---

Remove the deprecated `createCompletionCallbackMiddleware` and `CompletionCallbackOptions`. `createDeepAgent` already tells the launching agent when an async subagent task finishes, fails or waits for the user, so remove the middleware from your subagent's stack. The removed middleware posted the subagent's raw output to the parent's thread as a user message. The built-in notification labels it as subagent output and escapes it.

`start_async_task` no longer adds `callbackThreadId` to a subagent's input. Only this middleware read it.
