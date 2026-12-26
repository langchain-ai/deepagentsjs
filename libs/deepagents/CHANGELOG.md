# deepagents

## 1.18.0

### Minor Changes

- [#1175](https://github.com/langchain-ai/deepagentsjs/pull/1175) [`ec707e1`](https://github.com/langchain-ai/deepagentsjs/commit/ec707e1370c07f74e0263d9e0c01b79db5556c9f) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Remove the deprecated `createCompletionCallbackMiddleware` and `CompletionCallbackOptions`. `createDeepAgent` already tells the launching agent when an async subagent task finishes, fails or waits for the user, so remove the middleware from your subagent's stack. The removed middleware posted the subagent's raw output to the parent's thread as a user message. The built-in notification labels it as subagent output and escapes it.
  
  `start_async_task` no longer adds `callbackThreadId` to a subagent's input. Only this middleware read it.

### Patch Changes

- [#1176](https://github.com/langchain-ai/deepagentsjs/pull/1176) [`4d2113e`](https://github.com/langchain-ai/deepagentsjs/commit/4d2113ec2e7d573199580b8bdfabe84da70ed140) Thanks [@byhow](https://github.com/byhow)! - Summarization no longer shortens `write_file` and `edit_file` arguments in earlier messages by default. Shortening still runs when `truncateArgsSettings` sets a `trigger`.

- [#1161](https://github.com/langchain-ai/deepagentsjs/pull/1161) [`1ce95e9`](https://github.com/langchain-ai/deepagentsjs/commit/1ce95e9d303e09df0b653f995a86bec36d09858d) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Apply `read` permission rules to every `ls`, `glob` and `grep` result: when permission rules are configured, results whose path is not absolute are dropped instead of returned unchecked. `BaseSandbox.glob` (Daytona, Modal, Deno, LangSmith sandboxes) now returns absolute paths instead of paths relative to the search directory. `LocalShellBackend` returns `glob` paths from the root instead of the search directory in virtual mode, and absolute `ls` and `glob` paths in non-virtual mode.

- [#1174](https://github.com/langchain-ai/deepagentsjs/pull/1174) [`67d3c5f`](https://github.com/langchain-ai/deepagentsjs/commit/67d3c5f607a8b648f8841205eadd48655b90c92f) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Apply the agent's filesystem read permission rules to pinned skills: a skill is pinned only if `read_file` could read its `SKILL.md`. `createSkillsMiddleware` takes a `permissions` option, and a skills middleware passed in `middleware` without rules of its own gets the agent's.

- [#1163](https://github.com/langchain-ai/deepagentsjs/pull/1163) [`46e4f33`](https://github.com/langchain-ai/deepagentsjs/commit/46e4f33f7257e11549ded515ccef8d00410ac3c2) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Only pin a skill whose `SKILL.md` is in one of the skills middleware's sources, so a `skillsMetadata` entry sent in a run's input can't pin a file outside them.

- [#1085](https://github.com/langchain-ai/deepagentsjs/pull/1085) [`f77c1ff`](https://github.com/langchain-ai/deepagentsjs/commit/f77c1fff1185bd40f82f6633fe0c40c82960e500) Thanks [@mdrxy](https://github.com/mdrxy)! - Resolve supporting-file paths relative to `SKILL.md` and only recommend script execution for execute-capable backends.

## 1.17.3

### Patch Changes

- [#1143](https://github.com/langchain-ai/deepagentsjs/pull/1143) [`20d3ecd`](https://github.com/langchain-ai/deepagentsjs/commit/20d3ecd9d9b6fb056c5b72727e13f2b6eeaf64ea) Thanks [@hntrl](https://github.com/hntrl)! - Add an `ignore_case` option to the `grep` tool for case-insensitive literal search. Backends take it as `grep(pattern, path, glob, maxCount, { ignoreCase })` and declare support with `supportsGrepIgnoreCase`. Every built-in backend supports it. The tool offers `ignore_case` only when its backend supports it, and `CompositeBackend` forwards it only to routes that do; other searches stay case-sensitive. A `BaseSandbox` subclass that overrides `grep` has to handle `options.ignoreCase` and override `supportsGrepIgnoreCase` to opt in.

- [#1136](https://github.com/langchain-ai/deepagentsjs/pull/1136) [`147e3fc`](https://github.com/langchain-ai/deepagentsjs/commit/147e3fc9c89adf1a7adf4b97c0ed7fd599db4311) Thanks [@hntrl](https://github.com/hntrl)! - Write the first summarization history file without trying to download it first. Later summaries still append to the same session's history.

## 1.17.2

### Patch Changes

- [#1125](https://github.com/langchain-ai/deepagentsjs/pull/1125) [`680b097`](https://github.com/langchain-ai/deepagentsjs/commit/680b097afe19f813547ef8e539a9a5ac3d1a4061) Thanks [@sera-wi](https://github.com/sera-wi)! - Offloaded media keeps its `deepagents_blob` digest in the content block's `metadata` instead of a top-level key. References written by earlier versions still load.

- [#1116](https://github.com/langchain-ai/deepagentsjs/pull/1116) [`c75cefa`](https://github.com/langchain-ai/deepagentsjs/commit/c75cefac3d616a631542f97b592229fdafdbae80) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - `read_file` now reads up to 1000 lines by default instead of 100, matching Python. Explicit `offset`/`limit` still apply, and the skills prompt no longer tells the model to pass `limit=1000`.

- [#1132](https://github.com/langchain-ai/deepagentsjs/pull/1132) [`61b0f0e`](https://github.com/langchain-ai/deepagentsjs/commit/61b0f0e3519e4758ae3a1a1e03d7f3aa2eaaea21) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - GPT-6.1 Sol and Kimi K3.1 Pro (Fireworks) now use `task` and general-purpose subagent descriptions that reserve subagents for substantial, independent work. Harness profiles can now override the `task` tool description, with `{available_agents}` filled in with the subagent list.

## 1.17.1

### Patch Changes

- [#557](https://github.com/langchain-ai/deepagentsjs/pull/557) [`e21fb23`](https://github.com/langchain-ai/deepagentsjs/commit/e21fb23ec369c87f79e2bb01ef116f791431d662) Thanks [@johannes117](https://github.com/johannes117)! - fix(acp): run the filesystem backend in virtual mode so tool searches stay within the workspace instead of scanning (and crashing on) the host filesystem

- [#1084](https://github.com/langchain-ai/deepagentsjs/pull/1084) [`e261b7c`](https://github.com/langchain-ai/deepagentsjs/commit/e261b7c94625993947b591e37ed501c2d8f206ec) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): align the edit_file prompt with Python by removing the incorrect claim that editing an unread file raises an error

- [#1090](https://github.com/langchain-ai/deepagentsjs/pull/1090) [`2dd1d79`](https://github.com/langchain-ai/deepagentsjs/commit/2dd1d79860c5d1dcd83cd22c8e5171dbc6d188af) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(deepagents): drop the redundant backend line from the `execute` tool description; the tool is already hidden when the backend can't run commands

- [#1097](https://github.com/langchain-ai/deepagentsjs/pull/1097) [`a979eb9`](https://github.com/langchain-ai/deepagentsjs/commit/a979eb96c0066ccd18d43006f60e80e1c0911430) Thanks [@ccurme](https://github.com/ccurme)! - Reject later `write_file`, `edit_file`, and `delete` calls targeting the same normalized path within one model response, matching Python's filesystem middleware guard. This prevents same-response lost updates without changing backend atomicity.

- [#1096](https://github.com/langchain-ai/deepagentsjs/pull/1096) [`cc136b0`](https://github.com/langchain-ai/deepagentsjs/commit/cc136b0ef58f326066b018e18a2ed95e12b3f4a9) Thanks [@gethin-langchain](https://github.com/gethin-langchain)! - fix(deepagents): make the placeholder `ToolMessage` for a tool call with no recorded result cause-neutral, so it no longer claims another message cancelled the call when a run was stopped or restarted mid-tool

- [#1104](https://github.com/langchain-ai/deepagentsjs/pull/1104) [`ea4e981`](https://github.com/langchain-ai/deepagentsjs/commit/ea4e981cedc5e79cbcad3fb45448e63b5c83afd6) Thanks [@eliornl](https://github.com/eliornl)! - Remove the experimental v3 streaming types and the `streamTransformers` option.
  
  The v3 event stream (`streamEvents(..., { version: "v3" })`) was documented as experimental, and `langchain` 1.6.8 deprecated it. deepagents no longer layers its own types and options on top of it:
  
  - `DeepAgentRunStream` and `SubagentRunStream` are no longer exported from `deepagents`. If you still need them, import `AgentRunStream` and `SubagentRunStream` from `langchain` while it ships them.
  - `createDeepAgent` no longer accepts `streamTransformers`. TypeScript rejects the option, and plain JavaScript callers get it ignored.
  - `agent.streamEvents(..., { version: "v3" })` still runs. It now has the return type of langchain's `ReactAgent`, so `run.subagents` is no longer narrowed to the declared subagents, and `run.toolCalls` is typed from the `tools` option alone. Built-in tools such as `task` still arrive at run time but are no longer part of that type, and with no custom tools the element type is `never`. Annotate the run as langchain's `AgentRunStream` (`const run: AgentRunStream = await agent.streamEvents(...)`) to read every call with `name: string`.
  - The `TStreamTransformers` type parameter is removed from `createDeepAgent`, `CreateDeepAgentParams` and `DeepAgentTypeConfig`. On `createDeepAgent` and `CreateDeepAgentParams` it was the 6th of 8, so `TStateSchema` and `TSkills` each move up one position, and code that passes six or more explicit type arguments has to drop the sixth. On `DeepAgentTypeConfig` it was the 7th and last.
  
  To follow subagents, use `agent.stream()` with `streamMode` and `subgraphs: true`. Each subagent's chunks arrive under its own `tools:<id>` namespace, with the subagent's name as `lc_agent_name` in the message metadata:
  
  ```ts
  for await (const [namespace, mode, data] of await agent.stream(input, {
    streamMode: ["messages", "updates"],
    subgraphs: true,
  })) {
    if (mode === "messages" && namespace.length > 0) {
      const [message, metadata] = data;
      console.log(namespace[0], metadata.lc_agent_name, message.text);
    }
  }
  ```
  
  The `@langchain/langgraph-sdk` peer range now also accepts 2.x from 2.0.1. The 2.0.0 on npm is a deprecated build and stays excluded.

- [#1103](https://github.com/langchain-ai/deepagentsjs/pull/1103) [`d2f82ca`](https://github.com/langchain-ai/deepagentsjs/commit/d2f82ca52696198bf86819b6c3210fd9fd46e857) Thanks [@eliornl](https://github.com/eliornl)! - fix(deepagents): keep the summarization middleware's summary model call off the `messages` stream, so the summary text no longer arrives as an AI message before the real answer

## 1.17.0

### Minor Changes

- [#1058](https://github.com/langchain-ai/deepagentsjs/pull/1058) [`06fa9a9`](https://github.com/langchain-ai/deepagentsjs/commit/06fa9a9a91dedb7ac67c2838a5d349cdbc448c59) Thanks [@byhow](https://github.com/byhow)! - `createDeepAgent` stores `messages` as per-step deltas with a full copy every 50 updates, as Python deepagents does, instead of copying the whole conversation into every checkpoint. A 100-step run on `MemorySaver` stores 4.0 MB instead of 112.4 MB, and runs 5.5x faster per step. `getState` returns the same messages, and existing threads continue in place. A custom `stateSchema` keeps the delta channel unless it declares `messages` itself. Subagents defined by a spec still store full copies, while a deep agent passed as a subagent's `runnable` stores deltas.
  
  - Postgres users should upgrade `@langchain/langgraph-checkpoint-postgres` to 1.1.3 or later, which reads the deltas in a few paged queries.
  - Removing a message whose id is not in the state is now ignored instead of throwing.
  - The `@langchain/langgraph-checkpoint` floor rises to `^1.2.0`. With SQLite, use `@langchain/langgraph-checkpoint-sqlite` 1.1.0 or later so parallel tool results reload in call order.
  - Downgrading deepagents after it has saved threads is safe only while `@langchain/langgraph` stays at 1.5.1 or later. Earlier versions read those threads as having no messages.

### Patch Changes

- [#1075](https://github.com/langchain-ai/deepagentsjs/pull/1075) [`eed9717`](https://github.com/langchain-ai/deepagentsjs/commit/eed97173355dfb7a03ed7dc6cd062381c53a8584) Thanks [@eliornl](https://github.com/eliornl)! - fix(deepagents): stream async subagent runs to apps that join them
  
  The runs that the async subagent tools start on the same deployment, and the run that wakes the parent when a task finishes, now stream like an app's own runs. An app that joins one of these runs sees the reply token by token, including from subgraphs, and can replay events it missed. Subagents with a `url` keep their server's defaults.

## 1.16.5

### Patch Changes

- [#1046](https://github.com/langchain-ai/deepagentsjs/pull/1046) [`a7cb900`](https://github.com/langchain-ai/deepagentsjs/commit/a7cb90020ca886a533279774b1b7d9ee110060bf) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): bind filesystem permission decisions to the target the operation uses
  
  `read_file`, `write_file`, `edit_file` and `delete` now run on the resolved path that was checked, and refuse a path whose symlinks resolve into a different `CompositeBackend` route. On Linux, `FilesystemBackend` also holds the parent directory open and makes the final decision on its real location, so swapping a symlink or directory after the check cannot reach a denied target.

- [#1051](https://github.com/langchain-ai/deepagentsjs/pull/1051) [`b9501d4`](https://github.com/langchain-ai/deepagentsjs/commit/b9501d4824e424d31e9786273e674a8f51243019) Thanks [@byhow](https://github.com/byhow)! - fix(deepagents): stop `FilesystemBackend.downloadFiles` hanging on a FIFO
  
  `downloadFiles` opens files without blocking and reports `file_not_found` for anything that is not a regular file or directory, so a FIFO no longer hangs the call and a device such as `/dev/zero` is no longer read without limit.

- [#1000](https://github.com/langchain-ai/deepagentsjs/pull/1000) [`cca721d`](https://github.com/langchain-ai/deepagentsjs/commit/cca721d0289ca0f9eb1c483e2cbff1bc7dc07b81) Thanks [@byhow](https://github.com/byhow)! - Widen the `langsmith` peer range to `>=0.11.0 <1.0.0`, the range `langchain` 1.6 requires. The old range, `>=0.7.1 <0.10.0`, failed strict peer installs next to `langchain` 1.6 and let an install hold two `langsmith` copies.

- [#1037](https://github.com/langchain-ai/deepagentsjs/pull/1037) [`2a9144b`](https://github.com/langchain-ai/deepagentsjs/commit/2a9144b4ceb801936e217037483020542bc1a937) Thanks [@richardscarrott](https://github.com/richardscarrott)! - feat(deepagents): record the subagent's checkpoint namespace on the `task` tool message
  
  The `task` tool's `ToolMessage` carries `artifact: { checkpoint_ns }`, the checkpoint namespace the subagent saved under. A client can load a finished subagent's history from that namespace instead of scanning the thread's history.

## 1.16.4

### Patch Changes

- [#1035](https://github.com/langchain-ai/deepagentsjs/pull/1035) [`a0b7eb3`](https://github.com/langchain-ai/deepagentsjs/commit/a0b7eb3a08aba936065211e74c0fa428cd0bfb61) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - feat(deepagents): raise on model refusals by default and report subagent refusals
  
  A model refusal now throws `ModelRefusalError` instead of ending the run as if it succeeded. A subagent's refusal becomes its `task` result, and the main agent keeps going.

- [#1024](https://github.com/langchain-ai/deepagentsjs/pull/1024) [`ea67c7e`](https://github.com/langchain-ai/deepagentsjs/commit/ea67c7ec9d3d4fa1fa074220339325cd9a82b1d1) Thanks [@sera-wi](https://github.com/sera-wi)! - feat(deepagents): pass the `task` call id to subagents as `lc_subagent_tool_call_id`
  
  The `task` tool adds `lc_subagent_tool_call_id` to the subagent's config metadata, so traces, stream events and checkpointers that copy config metadata can tie a subagent back to the call that started it.

## 1.16.3

### Patch Changes

- [#1027](https://github.com/langchain-ai/deepagentsjs/pull/1027) [`e520516`](https://github.com/langchain-ai/deepagentsjs/commit/e520516c1ddef008b6929dc635c9459736b3dabb) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): clip long `grep` lines to a window around the match
  
  `grep` shows at most 2,000 characters of each matching line, centered on the match, so a hit on a huge single line (such as an offloaded minified JSON tool result) no longer returns the whole line.

- [#971](https://github.com/langchain-ai/deepagentsjs/pull/971) [`2160d18`](https://github.com/langchain-ai/deepagentsjs/commit/2160d187f5d5c330ed83e575ad0f406e98bdada3) Thanks [@hntrl](https://github.com/hntrl)! - Built-in middleware now omit their lifecycle hook inputs (the full agent state) from LangSmith traces via `tracePolicy: { processInputs: omitPayload }`. Hook outputs, model and tool runs, and streaming are unchanged. Requires `langchain` >= 1.6.2. QuickJS declares `@langchain/core` ^1.3.4 as a peer dependency for its runtime `omitPayload` import.

- [#950](https://github.com/langchain-ai/deepagentsjs/pull/950) [`ef35a77`](https://github.com/langchain-ai/deepagentsjs/commit/ef35a77099ec1a69b2592504c03f10a1b18e7474) Thanks [@richardscarrott](https://github.com/richardscarrott)! - feat(deepagents): read inline skill tool support from model profiles
  
  The skills middleware discloses a skill's tools inline for any model whose profile sets `midConversationTools`, instead of matching model names.

## 1.16.2

### Patch Changes

- [#996](https://github.com/langchain-ai/deepagentsjs/pull/996) [`f4b4fd4`](https://github.com/langchain-ai/deepagentsjs/commit/f4b4fd4f2b0944b1b1f09b894d96f2453abdcd0b) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Async subagent notifications carry notification metadata (`lc_source: "async_subagent"`, `lc_data`: the `TaskEvent`), read with `getNotificationMetadata`. `additional_kwargs.deepagents_notification` is still written and is deprecated.
  
  Requires `@langchain/core` 1.3.2 or later.

- [#997](https://github.com/langchain-ai/deepagentsjs/pull/997) [`0bf3e35`](https://github.com/langchain-ai/deepagentsjs/commit/0bf3e359c67bc6bcd695452e8ba582239925b6a7) Thanks [@jordanpramos](https://github.com/jordanpramos)! - `write_file`, `edit_file`, `glob` and `grep` now return a `status: "error"` tool message when the backend reports an error, as `delete` already does. Before, the error came back as a plain string, which was recorded as a successful tool call.

## 1.16.1

### Patch Changes

- [#980](https://github.com/langchain-ai/deepagentsjs/pull/980) [`bf83c27`](https://github.com/langchain-ai/deepagentsjs/commit/bf83c27fd322a56082590c3426bbcea9014a5b6e) Thanks [@byhow](https://github.com/byhow)! - `FilesystemMiddleware` no longer counts image blocks toward a tool result's eviction limit, and keeps them in the message when it evicts the result's text.

- [#1001](https://github.com/langchain-ai/deepagentsjs/pull/1001) [`fcb8249`](https://github.com/langchain-ai/deepagentsjs/commit/fcb8249fa02debf96a7c293af939ce4276ffaded) Thanks [@byhow](https://github.com/byhow)! - `StateBackend` stores binary uploads and writes as base64 text with `encoding: "base64"`, so threads with uploaded images or PDFs keep working after a JSON checkpointer round trip. Uploads at text paths whose bytes are not valid UTF-8 are kept byte-for-byte as `application/octet-stream` instead of being lossily decoded.

## 1.16.0

### Minor Changes

- [#964](https://github.com/langchain-ai/deepagentsjs/pull/964) [`f002924`](https://github.com/langchain-ai/deepagentsjs/commit/f002924f7bac66d36568684430a5d64337c06dfa) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - feat(deepagents): async subagents notify the agent that launched them (experimental)
  
  When an async subagent finishes, fails, is cancelled or pauses for a human, it now wakes the agent that started it with a notification message, so the agent no longer has to poll `check_async_task`.
  
  - `AsyncSubAgent` gains `notifyParent` (set `false` to turn notifications off), `webhook` (also POST each outcome to a URL), `updateStrategy: "enqueue"` (queue follow-ups behind the current run instead of interrupting it) and `mode: "fork"` (start the subagent with a copy of the parent's conversation).
  - A subagent paused for approval or input shows as `"waiting"`; the user answers it on the subagent's own thread.
  - `check_async_task` returns content blocks when the answer includes media.
  - `createCompletionCallbackMiddleware` is deprecated; using it alongside notifications sends two of them.

## 1.15.1

### Patch Changes

- [#966](https://github.com/langchain-ai/deepagentsjs/pull/966) [`0e4d3ee`](https://github.com/langchain-ai/deepagentsjs/commit/0e4d3ee00d0ff8873f285833893db66738a66eee) Thanks [@casparb](https://github.com/casparb)! - `ContextHubBackend.glob` now only returns files under its `path` argument.

## 1.15.0

### Minor Changes

- [#932](https://github.com/langchain-ai/deepagentsjs/pull/932) [`389e8da`](https://github.com/langchain-ai/deepagentsjs/commit/389e8da2325cd726171a32f6f1ce9103c8789119) Thanks [@richardscarrott](https://github.com/richardscarrott)! - feat(deepagents): pin skills by name via `pinnedSkills`
  
  Pass skill names in `pinnedSkills` to guarantee the model gets those skills' instructions, for example when a user names a skill with a `/skill:` command or a picker. Before the next model call, the skills middleware appends each named skill's `SKILL.md`, without its frontmatter, as its own `HumanMessage` marked with `additional_kwargs.lc_source: "pinned_skill"` and the skill's `name`, `path` and `description`. The middleware clears the key once it uses it, and skips an unknown or unreadable skill. A tool can pin skills by returning `Command({ update: { pinnedSkills } })`, and a pinned skill discloses its `metadata.include_tools` the same way reading it does. A custom middleware can declare the key on its state schema with the exported `pinnedSkillsValue`.

- [#929](https://github.com/langchain-ai/deepagentsjs/pull/929) [`9333679`](https://github.com/langchain-ai/deepagentsjs/commit/9333679d3b5a5e4fb4d5e0104bf0630213c3ffff) Thanks [@richardscarrott](https://github.com/richardscarrott)! - feat(deepagents): load a skill's tools only when the skill is read
  
  Skills can list tools in `metadata.include_tools`. Pass those tools to `createSkillsMiddleware` as `tools` (an array or a resolver), and pass that middleware to `createDeepAgent`. The model can't see or call a skill tool until it reads a skill that lists it. On models that accept tool definitions mid-conversation this keeps the prompt cache intact, and needs `@langchain/anthropic` >= 1.5.12 or `@langchain/openai` >= 1.6.2.
  
  The skills middleware now sits just before prompt caching, after custom and harness-profile middleware.

### Patch Changes

- [#919](https://github.com/langchain-ai/deepagentsjs/pull/919) [`b448f22`](https://github.com/langchain-ai/deepagentsjs/commit/b448f220866bbb5d41924dfdbb1e0079c3b11838) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Fix `CompositeBackend` matching routes by bare string prefix: a route `/foo` no longer captures `/foobar.txt`. Route prefixes are now normalized to a trailing slash, so `routePrefixes` returns `/foo/`, and `/foo` and `/foo/` register as the same route.

- [#928](https://github.com/langchain-ai/deepagentsjs/pull/928) [`5f42f2d`](https://github.com/langchain-ai/deepagentsjs/commit/5f42f2df3c814bebbac445c759a34f96c10bc036) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Check filesystem permissions against the path an operation actually touches: rule matching drops `.` segments, and with `FilesystemBackend` (directly or behind a `CompositeBackend` route) rules are also checked on the symlink-resolved target. A deny on either path blocks the call, so allow rules must cover a symlink's target (including OS-level links like macOS `/tmp` → `/private/tmp` in non-virtual mode).

- [#929](https://github.com/langchain-ai/deepagentsjs/pull/929) [`9333679`](https://github.com/langchain-ai/deepagentsjs/commit/9333679d3b5a5e4fb4d5e0104bf0630213c3ffff) Thanks [@richardscarrott](https://github.com/richardscarrott)! - Mark failed tool results with `status: "error"`. `read_file` returns a backend failure, such as a missing file, as an error `ToolMessage` instead of plain `Error: …` text. The patch tool calls middleware also marks the result it inserts for a tool call that never ran as an error.

## 1.14.2

### Patch Changes

- [#877](https://github.com/langchain-ai/deepagentsjs/pull/877) [`9189214`](https://github.com/langchain-ai/deepagentsjs/commit/91892146d1c25647ccb338096cde7c04edccedcc) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - feat(deepagents): add `offloadBinaryContent` option to `FilesystemMiddleware` to keep binary `read_file` content and inline `HumanMessage` media out of checkpointed message history. When enabled, payloads are written to the backend under `/blobs` and replaced in state with a small reference; model requests are rehydrated from a per-run cache or the backend.

- [#881](https://github.com/langchain-ai/deepagentsjs/pull/881) [`188c2b5`](https://github.com/langchain-ai/deepagentsjs/commit/188c2b5e4ef48b1c2fabba9a62a042b0d77f83ed) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Add `UnsupportedContentMiddleware`, which replaces input content the active model can't accept with a text placeholder before each model call, so a provider rejection doesn't fail every later turn too. `createDeepAgent` and subagents add it automatically, last in the middleware stack. File support is read from `model.profile.fileMimeTypes` (requires `@langchain/core@^1.2.14`, and `@langchain/openai@^1.6.1` for OpenAI/Azure models).
  
  `FilesystemMiddleware` also now recovers from a rejected `read_file` result that filtering missed: it retries once with the content replaced, and persists the swap to state.

## 1.14.1

### Patch Changes

- [#875](https://github.com/langchain-ai/deepagentsjs/pull/875) [`3dfb256`](https://github.com/langchain-ai/deepagentsjs/commit/3dfb2568cbf91d06c999287755c12a0198236047) Thanks [@ccurme](https://github.com/ccurme)! - Bound filesystem paths for offloaded tool results with long tool-call IDs.

- [#866](https://github.com/langchain-ai/deepagentsjs/pull/866) [`00dd5ec`](https://github.com/langchain-ai/deepagentsjs/commit/00dd5ec64f4a2c3571fc1b724cb6d052740b3dba) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(filesystem): reject symlinks in virtual-mode paths that resolve outside the sandbox root

## 1.14.0

### Minor Changes

- [#862](https://github.com/langchain-ai/deepagentsjs/pull/862) [`6e6b036`](https://github.com/langchain-ai/deepagentsjs/commit/6e6b03631611da36bae0a2ff62f8ba682a423a81) Thanks [@richardscarrott](https://github.com/richardscarrott)! - feat(deepagents): reload skills when `skillsMetadata` is set to `null`
  
  Skills are loaded once per thread and kept in state, so a long-lived thread never saw skills added, edited or deleted after its first run. Setting `skillsMetadata` to `null` now makes the next model call re-read every source and replace the stored list. A thread whose sources hold no skills also counts as loaded, so it stops listing the backend on every run — including threads checkpointed by earlier versions, which store `[]` and need an explicit `null` to reload.
  
  Loading moved from `beforeAgent` to `beforeModel`, so a reload is served by the next model call rather than the next run. Two consequences:
  
  - A middleware of your own can invalidate mid-run, from `afterModel`, and the following model call sees the fresh list.
  - With a `StateBackend`, a load now sees `files` written during the run, so a `SKILL.md` the agent just wrote is picked up.
  
  
  A fork inherits a pending invalidation: a fork spawned in the same iteration that set `skillsMetadata` to `null` reloads from its own sources rather than inheriting the parent's last loaded list.
  
  `skillsMetadata` is also part of the agent's state type now when `skills` is passed to `createDeepAgent`, which previously meant mounting `createSkillsMiddleware` by hand to reach it. Inference mirrors the runtime condition, so an omitted option or an empty literal contributes no state, while a non-literal `string[]` does.
  
  A middleware of your own can reach the field too: `skillsMetadataValue` is exported for declaring `skillsMetadata` on a custom middleware's state schema, since a middleware can only read and write the fields its own schema declares. Treat the value as opaque — it exists to be passed to `StateSchema`, and its concrete type may change.

## 1.13.5

### Patch Changes

- [#861](https://github.com/langchain-ai/deepagentsjs/pull/861) [`7f8d150`](https://github.com/langchain-ai/deepagentsjs/commit/7f8d150730a8c27b0dc852764406c9272967a440) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - feat(filesystem): replace read_file's line-number gutter with a status header
  
  Before:
  ```
       1	hello
       2	world
  ```
  
  After:
  ```
  @@ lines 1-2 of 2 @@
  hello
  world
  ```
  
  `read_file` now states its line range once, in a `@@ lines A-B[ of T] | ... @@` header above unmodified source, instead of a per-line prefix. Truncation and a clamped negative `offset` are now disclosed as terse header fields instead of prose.
  
  The quickjs provider's `stripLineNumbers` is updated to strip the new header (with a fallback to the legacy format) so sandboxed code still gets clean file content.

- [#847](https://github.com/langchain-ai/deepagentsjs/pull/847) [`9be2581`](https://github.com/langchain-ai/deepagentsjs/commit/9be2581ddae51f57ca6153e100d8b87ccf2c7c50) Thanks [@richardscarrott](https://github.com/richardscarrott)! - fix(deepagents): pin skills metadata on per-thread basis
  
  `createSkillsMiddleware` stored loaded skills in a `loadedSkills` closure, created once per middleware instance and reused for every invocation that instance serves. A single agent commonly serves many threads, so the first thread to load won for all of them: later threads were given the first thread's skills metadata and never saw their own. Skills are now loaded per invocation from graph state.

## 1.13.4

### Patch Changes

- [#842](https://github.com/langchain-ai/deepagentsjs/pull/842) [`eb859e8`](https://github.com/langchain-ai/deepagentsjs/commit/eb859e8b8e2ae533826c6857a2b0745fdd5e357b) Thanks [@byhow](https://github.com/byhow)! - fix(subagents): stop forwarding call-count bookkeeping across the subagent boundary

  Counters owned by `modelCallLimitMiddleware` and `toolCallLimitMiddleware` used to cross the subagent boundary in both directions, so parallel delegation failed with `InvalidUpdateError` and serial delegation let a subagent's reset rewind the parent's budget, defeating `runLimit`. Each agent now counts only its own calls, and deliberately shared state such as `files` is unaffected. Middleware outside those two can still collide, most notably a `mode: "fork"` subagent combined with parent-side custom middleware.

## 1.13.4-rc.0

### Patch Changes

- [#837](https://github.com/langchain-ai/deepagentsjs/pull/837) [`22cc873`](https://github.com/langchain-ai/deepagentsjs/commit/22cc873c3d7f85cb523c3390c65f4d041557992c) Thanks [@hntrl](https://github.com/hntrl)! - fix(middleware): omit repeated conversation and state inputs from owned middleware lifecycle traces

  Keep middleware spans and outputs, and preserve model/tool tracing and user-supplied middleware policies. Apply the defaults to standalone middleware, subagents, and QuickJS cleanup. Lifecycle chain events also receive the omitted inputs.

## 1.13.3

### Patch Changes

- [#797](https://github.com/langchain-ai/deepagentsjs/pull/797) [`b393223`](https://github.com/langchain-ai/deepagentsjs/commit/b393223f6f6f37716979ee23ed561338f7ea63fc) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Enforce harness-profile tool exclusions inside declarative subagents using each subagent model's profile.

- [#800](https://github.com/langchain-ai/deepagentsjs/pull/800) [`2cce30d`](https://github.com/langchain-ai/deepagentsjs/commit/2cce30d269f25d3b8836bdce73ea84c08f8e4fbb) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Add experimental conversation forking for subagents (`mode: "fork"`), inheriting the parent's message history and system prompt for prompt-cache reuse.

- [#810](https://github.com/langchain-ai/deepagentsjs/pull/810) [`5f69f35`](https://github.com/langchain-ai/deepagentsjs/commit/5f69f3510b4ecc7e9ad989c009e5ea16886ff812) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - Fix a declarative subagent silently getting no tools when it omitted its own `tools` field (now correctly falls back to the parent's tools, as documented), and make `createDeepAgent` throw at construction if two subagents share a name instead of silently letting the later one win. Also drop the separate `ForkedSubAgent` type — `mode: "fork"` is now just a value on `SubAgent` — and allow a fork to declare its own `systemPrompt`, appended to the parent's inherited prompt instead of being rejected.

## 1.13.2

### Patch Changes

- [#786](https://github.com/langchain-ai/deepagentsjs/pull/786) [`3ab66a7`](https://github.com/langchain-ai/deepagentsjs/commit/3ab66a7470248004da795f85c3eda2c0f6e20b23) Thanks [@hntrl](https://github.com/hntrl)! - feat(filesystem): report remaining lines for paginated file reads

  Add optional read pagination metadata across built-in backends and append a model-facing continuation notice when more source lines remain. Size-based truncation now preserves complete source-line boundaries and recalculates the next offset so subsequent reads do not skip hidden content.

- [#793](https://github.com/langchain-ai/deepagentsjs/pull/793) [`a78d727`](https://github.com/langchain-ai/deepagentsjs/commit/a78d72745a5b35cdebdad4986d28e7979057948e) Thanks [@ccurme](https://github.com/ccurme)! - Reject tool calls excluded by harness profiles instead of only hiding the tools from model requests.

## 1.13.1

### Patch Changes

- [#771](https://github.com/langchain-ai/deepagentsjs/pull/771) [`bcc2f5d`](https://github.com/langchain-ai/deepagentsjs/commit/bcc2f5d0a8ac22898b716fc00b425fee208c8b86) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(deepagents): require `mode: "fork"` on `ForkedSubAgent`

  `ForkedSubAgent.mode` was optional, defaulting to being omitted per its own documented example. Since `SubAgent.systemPrompt` is also optional, a `ForkedSubAgent` that omitted `mode` had the same shape as a plain `SubAgent` and silently misrouted between forking and non-forking behavior. `mode: "fork"` is now required on `ForkedSubAgent`, closing the ambiguity.

- [#776](https://github.com/langchain-ai/deepagentsjs/pull/776) [`95afe3e`](https://github.com/langchain-ai/deepagentsjs/commit/95afe3e2682622067a263d2d24129985535b0f3b) Thanks [@baskaryan](https://github.com/baskaryan)! - chore(deepagents): widen the `langsmith` peer range to `>=0.7.1 <0.10.0`

  The upper bound stops below 0.10.0 rather than 1.0.0 because langsmith is pre-1.0 and ships breaking changes in minor bumps, so a new minor should be adopted deliberately instead of pre-authorized.

## 1.13.0

### Minor Changes

- [#675](https://github.com/langchain-ai/deepagentsjs/pull/675) [`ba8d4aa`](https://github.com/langchain-ai/deepagentsjs/commit/ba8d4aa71664c23027e57eee0fcaa2701d60408f) Thanks [@hntrl](https://github.com/hntrl)! - feat(filesystem): add recursive delete tool

- [#752](https://github.com/langchain-ai/deepagentsjs/pull/752) [`b20d6ad`](https://github.com/langchain-ai/deepagentsjs/commit/b20d6adc3dc7caf01281832548a17f381561318c) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - feat(deepagents): add `ForkedSubAgent` for subagent conversation forking

  Lets a subagent inherit the parent's conversation history instead of only seeing the task description.

### Patch Changes

- [#759](https://github.com/langchain-ai/deepagentsjs/pull/759) [`85a55e1`](https://github.com/langchain-ai/deepagentsjs/commit/85a55e14da6cb19877ddd81d898d78d6ededfe74) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): cap sandbox glob find so root searches cannot OOM the host

  Recursive glob listed every path under the search root (and with `-L` could loop through `/proc/*/root`). Prune virtual filesystems and soft-cap find output so a `glob("**/x", "/")` cannot exhaust the runtime heap.

- [#768](https://github.com/langchain-ai/deepagentsjs/pull/768) [`f124127`](https://github.com/langchain-ai/deepagentsjs/commit/f124127255fbd4e4b03eb84a4b39c70421a07e35) Thanks [@casparb](https://github.com/casparb)! - fix(deepagents): accept permission paths that exactly equal a composite route

  A permission path equal to a single-file mount (e.g. `/instructions.md`) was rejected when the backend supported execution, forcing users to write `/instructions.md/**`. The route-scoping check now also accepts the route root itself. Sibling prefixes such as `/workspace2/**` for route `/workspace` remain rejected.

- [#769](https://github.com/langchain-ai/deepagentsjs/pull/769) [`d4045de`](https://github.com/langchain-ai/deepagentsjs/commit/d4045de67715bf3cd6198b0d516d176c0e4b75d0) Thanks [@hntrl](https://github.com/hntrl)! - chore(deps): update langgraph deps to track serialization fix

## 1.12.4

### Patch Changes

- [#747](https://github.com/langchain-ai/deepagentsjs/pull/747) [`b2afb8d`](https://github.com/langchain-ai/deepagentsjs/commit/b2afb8d600570b633fd97d4d2f8fd8bdb229ce35) Thanks [@casparb](https://github.com/casparb)! - fix(deepagents): batch concurrent Context Hub mutations

- [#751](https://github.com/langchain-ai/deepagentsjs/pull/751) [`68337fc`](https://github.com/langchain-ai/deepagentsjs/commit/68337fcca19a6d7cc18e8917d575ea9ca3aebcbe) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(deepagents): coerce grep tool's max_count to a number

- [#749](https://github.com/langchain-ai/deepagentsjs/pull/749) [`7550c65`](https://github.com/langchain-ai/deepagentsjs/commit/7550c65204bdd9141a88b9b42d46899e05c7bc43) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(deepagents): exclude summarization state from subagent input/output

## 1.12.3

### Patch Changes

- [#724](https://github.com/langchain-ai/deepagentsjs/pull/724) [`77e104f`](https://github.com/langchain-ai/deepagentsjs/commit/77e104f26a62ae34afbb1393edf191009d37280c) Thanks [@gethin-langchain](https://github.com/gethin-langchain)! - feat(deepagents): add `output_mode` parameter to the `grep` tool (`files_with_matches` / `content` / `count`)

- [#732](https://github.com/langchain-ai/deepagentsjs/pull/732) [`239be7e`](https://github.com/langchain-ai/deepagentsjs/commit/239be7e883227e463504652bc00272ec947a21a6) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): disable summary-input trimming by default

  Match Python DeepAgents by providing the full selected conversation to the summarizer unless `trimTokensToSummarize` is explicitly configured. This prevents oversized tool results from producing context-empty summaries under the default configuration.

- [#739](https://github.com/langchain-ai/deepagentsjs/pull/739) [`1439bbf`](https://github.com/langchain-ai/deepagentsjs/commit/1439bbfb267e92b7a19ce0924399591495976c21) Thanks [@taoche](https://github.com/taoche)! - fix(deepagents): extract text from content blocks when building the summary

## 1.12.2

### Patch Changes

- [#723](https://github.com/langchain-ai/deepagentsjs/pull/723) [`590c2a5`](https://github.com/langchain-ai/deepagentsjs/commit/590c2a5042473f096d5fac5ddbb4be96e2ace0f2) Thanks [@thushanth-bengre-langchain](https://github.com/thushanth-bengre-langchain)! - fix(deepagents): prevent stack overflow in CompositeBackend grep/glob on huge result sets, and add a grep match-count cap

  `CompositeBackend` accumulated merged `ls`/`grep`/`glob` results with `push(...entries)`, which passes every entry as a separate function argument and overflows the call stack (RangeError: Maximum call stack size exceeded) when a broad search over a large tree returns hundreds of thousands of entries. Results are now accumulated with a plain loop, so no result-set size can overflow the stack.

  `grep` also gains an optional `maxCount` (backend) / `max_count` (tool) cap, mirroring the Python SDK. When the cap is hit, results are flagged `truncated: true` on `GrepResult`/`GlobResult` and the grep tool appends a note telling the model to narrow the search. The cap defaults to 1000 via the `grepMaxCount` middleware option (set to `null` to disable). `CompositeBackend` splits the budget across routed backends and OR-propagates the `truncated` flag on merged results.

## 1.12.1

### Patch Changes

- [#713](https://github.com/langchain-ai/deepagentsjs/pull/713) [`ffec5de`](https://github.com/langchain-ai/deepagentsjs/commit/ffec5de0e66ed5ab64bc4c6bee2ff90effb4bfa1) Thanks [@gethin-langchain](https://github.com/gethin-langchain)! - fix(deepagents): grep/glob match when `path` points directly at a file

## 1.12.0

### Minor Changes

- [#703](https://github.com/langchain-ai/deepagentsjs/pull/703) [`d25097f`](https://github.com/langchain-ai/deepagentsjs/commit/d25097f78d0e66741da34e1d74551f3c19991126) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): adopt more minimal prompting

  We've observed that current models don't need as verbose of prompting guidance, so we're reducing the amount of perscriptive guidance that deepagents has. This is reflected in the generic system prompt (which is now blank), and in the tool descriptions (which have been simplified).

- [#708](https://github.com/langchain-ai/deepagentsjs/pull/708) [`1225a7f`](https://github.com/langchain-ai/deepagentsjs/commit/1225a7ff8673686c2a3c0411636a9511b7d8d0d0) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): make todo middleware opt-in

- [#674](https://github.com/langchain-ai/deepagentsjs/pull/674) [`dd142fe`](https://github.com/langchain-ai/deepagentsjs/commit/dd142fe4fc54c986d5bcf51211d9a839a427e931) Thanks [@hntrl](https://github.com/hntrl)! - feat(filesystem): allow `write_file` to create missing files or completely replace existing files

## 1.12.0-rc.1

### Minor Changes

- [#708](https://github.com/langchain-ai/deepagentsjs/pull/708) [`1225a7f`](https://github.com/langchain-ai/deepagentsjs/commit/1225a7ff8673686c2a3c0411636a9511b7d8d0d0) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): make todo middleware opt-in

## 1.12.0-rc.0

### Minor Changes

- [#703](https://github.com/langchain-ai/deepagentsjs/pull/703) [`d25097f`](https://github.com/langchain-ai/deepagentsjs/commit/d25097f78d0e66741da34e1d74551f3c19991126) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): adopt more minimal prompting

  We've observed that current models don't need as verbose of prompting guidance, so we're reducing the amount of perscriptive guidance that deepagents has. This is reflected in the generic system prompt (which is now blank), and in the tool descriptions (which have been simplified).

- [#674](https://github.com/langchain-ai/deepagentsjs/pull/674) [`dd142fe`](https://github.com/langchain-ai/deepagentsjs/commit/dd142fe4fc54c986d5bcf51211d9a839a427e931) Thanks [@hntrl](https://github.com/hntrl)! - feat(filesystem): allow `write_file` to create missing files or completely replace existing files

## 1.11.1

### Patch Changes

- [#693](https://github.com/langchain-ai/deepagentsjs/pull/693) [`2ebb178`](https://github.com/langchain-ai/deepagentsjs/commit/2ebb1785e4625ecf82635582e17fe41fbfbac603) Thanks [@colifran](https://github.com/colifran)! - fix(deepagents): return recoverable errors for invalid/denied filesystem tool paths instead of throwing

## 1.11.0

### Minor Changes

- [#671](https://github.com/langchain-ai/deepagentsjs/pull/671) [`6ae9d1e`](https://github.com/langchain-ai/deepagentsjs/commit/6ae9d1eab92131ea9cfd7bef024cf1ab343641ea) Thanks [@hntrl](https://github.com/hntrl)! - feat(filesystem): add allowlist for filesystem middleware tools

- [#669](https://github.com/langchain-ai/deepagentsjs/pull/669) [`4643148`](https://github.com/langchain-ai/deepagentsjs/commit/4643148e8b64c796d3144210bac3ad1c6f5b2091) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): add structured system prompt configuration

- [#673](https://github.com/langchain-ai/deepagentsjs/pull/673) [`eb18c70`](https://github.com/langchain-ai/deepagentsjs/commit/eb18c70d8d0871bc72aeb8be6581a98506829c6f) Thanks [@hntrl](https://github.com/hntrl)! - feat(backends): add delete protocol support

  Adds a `DeleteResult` type and optional backend `delete` method, preserves delete through backend protocol adaptation, and implements file deletion across the built-in state, store, filesystem, composite, context hub, sandbox, and node-vfs backends.

### Patch Changes

- [#691](https://github.com/langchain-ai/deepagentsjs/pull/691) [`39a7049`](https://github.com/langchain-ai/deepagentsjs/commit/39a7049e4dbf99a31223c4e31cf79a2ed5115634) Thanks [@colifran](https://github.com/colifran)! - fix(deepagents): backend adapter drops route prefixes

- [#672](https://github.com/langchain-ai/deepagentsjs/pull/672) [`cc26c41`](https://github.com/langchain-ai/deepagentsjs/commit/cc26c41df2851acacc86a743878b5c847a8f5d59) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): allow custom middleware to replace defaults by name

## 1.10.8

### Patch Changes

- [#668](https://github.com/langchain-ai/deepagentsjs/pull/668) [`7c8a770`](https://github.com/langchain-ai/deepagentsjs/commit/7c8a770fac90fd50dfe08af67a0ce073a33e4ef7) Thanks [@colifran](https://github.com/colifran)! - fix(deepagents): fast-glob follows directory symlink cycles leading to ELOOP crashes

## 1.10.7

### Patch Changes

- [#659](https://github.com/langchain-ai/deepagentsjs/pull/659) [`8efde93`](https://github.com/langchain-ai/deepagentsjs/commit/8efde93792dfc324e70b441eacbb810532f347c4) Thanks [@Kowshik4593](https://github.com/Kowshik4593)! - Fix: Normalize `path` to `file_path` in filesystem tools (`read_file`, `write_file`, and `edit_file`) and align the prompt documentation examples to prevent validation schema failures on weaker/custom models.

## 1.10.6

### Patch Changes

- [#608](https://github.com/langchain-ai/deepagentsjs/pull/608) [`d7ecab2`](https://github.com/langchain-ai/deepagentsjs/commit/d7ecab2d9f9d41321a043eed6edc3366a1381a67) Thanks [@aolsenjazz](https://github.com/aolsenjazz)! - fix(deepagents): forward subagent results as text

  Fixed a 400 `invalid_request_error` that occurred when a subagent used an Anthropic server-side tool (web search, web fetch, or code execution): the subagent's `server_tool_use`/`*_tool_result` blocks were forwarded to the parent agent as `tool_result` content, which the API rejects. Subagent results are now passed back to the parent as their text content (matching the Python implementation), which resolves the error and also handles a trailing empty `end_turn` message.

- [#656](https://github.com/langchain-ai/deepagentsjs/pull/656) [`1a2b2df`](https://github.com/langchain-ai/deepagentsjs/commit/1a2b2df5528f0f61870b054fff8291355f6a2a0b) Thanks [@colifran](https://github.com/colifran)! - fix(deepagents): default unknown file extensions to text/plain

- [#611](https://github.com/langchain-ai/deepagentsjs/pull/611) [`42f34b6`](https://github.com/langchain-ai/deepagentsjs/commit/42f34b65ededf4a1fbf3cd4bbff486ddfeb320e9) Thanks [@aolsenjazz](https://github.com/aolsenjazz)! - feat(deepagents): add bedrockPromptCachingMiddleware to default stack

  Add bedrockPromptCachingMiddleware to default middleware stack. This automatically opts-in to Bedrock prompt caching for Nova and Anthropic models

- [#613](https://github.com/langchain-ai/deepagentsjs/pull/613) [`0ae10d7`](https://github.com/langchain-ai/deepagentsjs/commit/0ae10d7e26c84203a5273939c9ad7a9c8c8661c6) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): declare LangChain runtime packages as peer dependencies

  Move `@langchain/core`, `@langchain/langgraph`, `@langchain/langgraph-sdk`, and
  `langchain` from `dependencies` to `peerDependencies`, and also declare
  `@langchain/langgraph-checkpoint` as a peer (its `BaseCheckpointSaver`/`BaseStore`
  types are part of the public API), so they resolve to a single shared instance in
  the consumer's tree. Previously they were bundled as regular
  dependencies, which let a consumer end up with two copies of `@langchain/core`
  (e.g. `1.2.0` vs `1.2.1`). Because these packages ship classes with private/
  protected fields, the duplicate copies are treated as nominally distinct types,
  producing errors like passing a `ChatOpenAI` model to `createDeepAgent` or a
  compiled graph to the local protocol helpers. As peers, the app controls the
  version and bumping `@langchain/core` no longer requires a `deepagents` release.

## 1.10.5

### Patch Changes

- [#598](https://github.com/langchain-ai/deepagentsjs/pull/598) [`7c4a11e`](https://github.com/langchain-ai/deepagentsjs/commit/7c4a11eacc11c3720b70d802068300ac3b4d8651) Thanks [@christian-bromann](https://github.com/christian-bromann)! - refactor(stream): use langchain `run.subagents` instead of bespoke transformer

  Remove deepagents' custom `createSubagentTransformer` and rely on the native
  subagent stream that `createAgent` registers (langchain#37739). Keep
  `DeepAgentRunStream` as a compile-time overlay that narrows `run.subagents` to
  declared subagent specs. Update streaming tests for `cause` and per-subagent
  message coverage.

## 1.10.4

### Patch Changes

- [#551](https://github.com/langchain-ai/deepagentsjs/pull/551) [`18557db`](https://github.com/langchain-ai/deepagentsjs/commit/18557db7bbdf92052ed5f994512fb70e11989e69) Thanks [@antonnak](https://github.com/antonnak)! - fix(deepagents): gate cache_control writes on per-call request.model

  `createCacheBreakpointMiddleware` and `createMemoryMiddleware` were gating
  the Anthropic-specific `cache_control` write at agent-creation time only.
  When `modelFallbackMiddleware` swapped `request.model` to a non-Anthropic
  provider mid-flight (e.g. on Anthropic 5xx), the marker leaked through
  and the fallback provider rejected the request with
  `400 Unknown parameter: 'cache_control'`. Both middlewares now also
  check `isAnthropicModel(request.model)` inside `wrapModelCall`. Fixes [#550](https://github.com/langchain-ai/deepagentsjs/issues/550).

- [#591](https://github.com/langchain-ai/deepagentsjs/pull/591) [`773cac5`](https://github.com/langchain-ai/deepagentsjs/commit/773cac5dc7efc7843dd882642d91f7d64d6fde81) Thanks [@colifran](https://github.com/colifran)! - chore(deepagents): expose createSubAgent

- [#541](https://github.com/langchain-ai/deepagentsjs/pull/541) [`1ca6dc9`](https://github.com/langchain-ai/deepagentsjs/commit/1ca6dc92fd40a6d845d24b95ba14b8f2643db394) Thanks [@ixchio](https://github.com/ixchio)! - fix getMimeType to return application/octet-stream for unknown file extensions instead of text/plain

- [#572](https://github.com/langchain-ai/deepagentsjs/pull/572) [`03df237`](https://github.com/langchain-ai/deepagentsjs/commit/03df237385fbdfefd862076c5588eb39cb6e43c3) Thanks [@hntrl](https://github.com/hntrl)! - fix: scope CompositeBackend grep/glob route fanout by search path

  CompositeBackend now limits fallback route fanout to routes mounted under the requested search path, instead of querying all routed backends unconditionally.

  This avoids unrelated routed backend calls (and side-effect errors) for scoped searches like `path="/workspace"`, while preserving full fanout behavior at root (`path="/"`).

- [#574](https://github.com/langchain-ai/deepagentsjs/pull/574) [`84f3c0c`](https://github.com/langchain-ai/deepagentsjs/commit/84f3c0c2f1cad271191bcc138b84ba5b9c9205c9) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): add explicit browser and node entrypoints
  - add `deepagents/browser` and `deepagents/node` subpath exports
  - route browser bundlers to the browser-safe bundle via the root `browser` export condition
  - avoid named Node builtin imports in backend utils that can break browser builds
  - document browser guidance to import from `deepagents/browser`

- [#592](https://github.com/langchain-ai/deepagentsjs/pull/592) [`72cfb0c`](https://github.com/langchain-ai/deepagentsjs/commit/72cfb0c0384b30059b5e8028139a2e167c1be882) Thanks [@colifran](https://github.com/colifran)! - feat(quickjs): implement default subagent primitive in code interpreter for programmatic subagent calling

- [#566](https://github.com/langchain-ai/deepagentsjs/pull/566) [`04cc3fc`](https://github.com/langchain-ai/deepagentsjs/commit/04cc3fc26001ee566ed94de44c2dda2cf6adecc4) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): propagate subagent `lc_agent_name` during task delegation
  - Ensure `task` tool subagent invocations override `metadata.lc_agent_name` with the selected `subagent_type`.
  - Add regression coverage for both compiled subagents (`runnable`) and standard subagent specs to verify tool-time metadata reflects the active subagent.
  - Update the `langsmith` peer dependency range in `deepagents` to `^0.7.1`.

- [#595](https://github.com/langchain-ai/deepagentsjs/pull/595) [`18fbb48`](https://github.com/langchain-ai/deepagentsjs/commit/18fbb4839050e98ae3cfd36ec69b11f0725ad6d6) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): count tokens once per model call in summarization middleware

  `createSummarizationMiddleware` counted tokens twice on every model call—once
  inside `truncateArgs` and again for the should-summarize check—even when
  nothing was truncated or summarized. Count once and pass the total into
  `truncateArgs`; recount only when truncation actually modifies messages.

- [#242](https://github.com/langchain-ai/deepagentsjs/pull/242) [`e3d4b53`](https://github.com/langchain-ai/deepagentsjs/commit/e3d4b5367b1825df56c919b483ec4a3e117d631f) Thanks [@alvedder](https://github.com/alvedder)! - feat(deepagents): support direct skill paths as sources in createSkillsMiddleware

## 1.10.3

### Patch Changes

- [#500](https://github.com/langchain-ai/deepagentsjs/pull/500) [`bfb6eec`](https://github.com/langchain-ai/deepagentsjs/commit/bfb6eecdfe617645b3bdebf9a60d4b08e575cef7) Thanks [@colifran](https://github.com/colifran)! - feat(quickjs): add swarm task tool

- [#288](https://github.com/langchain-ai/deepagentsjs/pull/288) [`9c666ba`](https://github.com/langchain-ai/deepagentsjs/commit/9c666ba44adc1f8b428546c2191ea71d88b03998) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): handle non-string content blocks in tool result sizechecking

- [#549](https://github.com/langchain-ai/deepagentsjs/pull/549) [`9221c8a`](https://github.com/langchain-ai/deepagentsjs/commit/9221c8a2b5236954f674e30f3ef0e2962f54fb56) Thanks [@colifran](https://github.com/colifran)! - chore(deepagents): move required ptc tools to metadata

- [#537](https://github.com/langchain-ai/deepagentsjs/pull/537) [`f6d3f13`](https://github.com/langchain-ai/deepagentsjs/commit/f6d3f13559bd2d9dfad63e379b59ad7577e828be) Thanks [@hntrl](https://github.com/hntrl)! - bump langsmith sdk version

## 1.10.2

### Patch Changes

- [#533](https://github.com/langchain-ai/deepagentsjs/pull/533) [`f088089`](https://github.com/langchain-ai/deepagentsjs/commit/f0880899ea6726b7320b0888d0f6a10a7749e1bf) Thanks [@vishnu-ssuresh](https://github.com/vishnu-ssuresh)! - feat(deepagents): add `ContextHubBackend` for LangSmith Hub agent repos

- [#526](https://github.com/langchain-ai/deepagentsjs/pull/526) [`7c33a86`](https://github.com/langchain-ai/deepagentsjs/commit/7c33a8695f2e16217779bef5c6fca28230f18815) Thanks [@colifran](https://github.com/colifran)! - feat(deepagents): implement harness profiles

## 1.10.1

### Patch Changes

- [#479](https://github.com/langchain-ai/deepagentsjs/pull/479) [`f164f99`](https://github.com/langchain-ai/deepagentsjs/commit/f164f992e06a157573612fb2640232f44d9daa18) Thanks [@ramon-langchain](https://github.com/ramon-langchain)! - feat(deepagents): add snapshot/start/stop lifecycle to LangSmithSandbox

## 1.10.0

### Minor Changes

- [#458](https://github.com/langchain-ai/deepagentsjs/pull/458) [`b1e1b7b`](https://github.com/langchain-ai/deepagentsjs/commit/b1e1b7bd3bcc3bd5b03dd461e72559ed69c77e22) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagents): new events streaming

## 1.9.1

### Patch Changes

- [#501](https://github.com/langchain-ai/deepagentsjs/pull/501) [`5b0eaea`](https://github.com/langchain-ai/deepagentsjs/commit/5b0eaea7b20461414983b71ba08d26d078b49214) Thanks [@sukhmanghotraa](https://github.com/sukhmanghotraa)! - fix: bump @langchain/core to ^1.1.42 across all workspace packages

- [#442](https://github.com/langchain-ai/deepagentsjs/pull/442) [`e90171a`](https://github.com/langchain-ai/deepagentsjs/commit/e90171abe4bcc76767246be470a7b17b94692f41) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): closer align store backend with Python

- [#496](https://github.com/langchain-ai/deepagentsjs/pull/496) [`8fd575f`](https://github.com/langchain-ai/deepagentsjs/commit/8fd575f06ca27cb0bef1a649aa34124a2c04ddd3) Thanks [@colifran](https://github.com/colifran)! - feat(deepagents): implement functional skills for quickjs middleware

- [#448](https://github.com/langchain-ai/deepagentsjs/pull/448) [`3657941`](https://github.com/langchain-ai/deepagentsjs/commit/3657941ea36b21b9b512c1eb68a250ae79124383) Thanks [@ItayCoCo](https://github.com/ItayCoCo)! - fix: follow symlinks in sandbox find commands by adding -L flag to find invocations in buildLsCommand, buildFindCommand, and buildGrepCommand

- [#486](https://github.com/langchain-ai/deepagentsjs/pull/486) [`998d772`](https://github.com/langchain-ai/deepagentsjs/commit/998d772a07acc76fcc0d419e65b3c74a64d9ac52) Thanks [@colifran](https://github.com/colifran)! - feat(quickjs): remove built-in VFS globals, add PTC instance injection and StateBackend read-your-writes

- [#470](https://github.com/langchain-ai/deepagentsjs/pull/470) [`55f3bd8`](https://github.com/langchain-ai/deepagentsjs/commit/55f3bd8d74cac22d124fd6d1b11538dc2c2c2aec) Thanks [@jacoblee93](https://github.com/jacoblee93)! - Adds agent type metadata prop to configurable

- [#451](https://github.com/langchain-ai/deepagentsjs/pull/451) [`79e20e1`](https://github.com/langchain-ai/deepagentsjs/commit/79e20e18082a19b65094b953cd857908a7525801) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - remove unconditional @langchain/anthropic import

- [#465](https://github.com/langchain-ai/deepagentsjs/pull/465) [`2442d7d`](https://github.com/langchain-ai/deepagentsjs/commit/2442d7d080c8a1008197eda526de52400303dd72) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): route summarization through active request model

- [#492](https://github.com/langchain-ai/deepagentsjs/pull/492) [`43cd121`](https://github.com/langchain-ai/deepagentsjs/commit/43cd121133562abf0dee76c6db01f2bde0eb3fd3) Thanks [@colifran](https://github.com/colifran)! - implement file system permissions for fs middleware tools

- [#459](https://github.com/langchain-ai/deepagentsjs/pull/459) [`2994444`](https://github.com/langchain-ai/deepagentsjs/commit/2994444f32a6c0503defa6157652e742361abb00) Thanks [@open-swe](https://github.com/apps/open-swe)! - fix(deepagents): skill loading should default to 1000 lines

## 1.9.0

### Minor Changes

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): support multimodal files for backends

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - chore(deepagents): refactor backend method names - lsInfo -> ls, grepRaw -> grep, globInfo -> glob

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - feat(sdk): add async subagent middleware for remote LangGraph servers

### Patch Changes

- [#434](https://github.com/langchain-ai/deepagentsjs/pull/434) [`89ee206`](https://github.com/langchain-ai/deepagentsjs/commit/89ee206ba6dd07f895c662755a2058b08fcb5315) Thanks [@hntrl](https://github.com/hntrl)! - bump langgraph + langchain versions

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - feat(deepagents): add completion notifier middleware for async subagents

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - chore(sdk): unify sync subagents and async subagents into a single property

- [#419](https://github.com/langchain-ai/deepagentsjs/pull/419) [`815bc0f`](https://github.com/langchain-ai/deepagentsjs/commit/815bc0fac4b4d0d9b3e7fb97dd64ed8e2bbfb317) Thanks [@colifran](https://github.com/colifran)! - fix: deprecate backend factories and support zero-arg constructors for StateBackend and StoreBackend

- [#422](https://github.com/langchain-ai/deepagentsjs/pull/422) [`dc030a5`](https://github.com/langchain-ai/deepagentsjs/commit/dc030a5238534b8f63bc9d28b1608ded45e2fffc) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - fix: add default value to grep tool glob schema for strict mode compatibility

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - rename completion notifier to completion callback and align names

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - extend supported file types

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): align prompt templates with runtime behavior
  - Align `read_file` long-line guidance with runtime behavior by rendering `MAX_LINE_LENGTH` in the prompt.
  - Normalize middleware prompt/template text for filesystem, memory, subagents, and summarization to match current behavior and improve consistency.
  - Remove Python-specific phrasing from skills guidance to keep descriptions language-agnostic.

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - clean up factory method middleware wiring

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - chore(sdk): update async subagent middleware for agent protocol

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - fix(sdk): AsyncTask updatedAt field doesn't update on task status changes

## 1.9.0-alpha.1

### Patch Changes

- [#419](https://github.com/langchain-ai/deepagentsjs/pull/419) [`815bc0f`](https://github.com/langchain-ai/deepagentsjs/commit/815bc0fac4b4d0d9b3e7fb97dd64ed8e2bbfb317) Thanks [@colifran](https://github.com/colifran)! - fix: deprecate backend factories and support zero-arg constructors for StateBackend and StoreBackend

- [#422](https://github.com/langchain-ai/deepagentsjs/pull/422) [`dc030a5`](https://github.com/langchain-ai/deepagentsjs/commit/dc030a5238534b8f63bc9d28b1608ded45e2fffc) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - fix: add default value to grep tool glob schema for strict mode compatibility

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - rename completion notifier to completion callback and align names

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - extend supported file types

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): align prompt templates with runtime behavior
  - Align `read_file` long-line guidance with runtime behavior by rendering `MAX_LINE_LENGTH` in the prompt.
  - Normalize middleware prompt/template text for filesystem, memory, subagents, and summarization to match current behavior and improve consistency.
  - Remove Python-specific phrasing from skills guidance to keep descriptions language-agnostic.

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - clean up factory method middleware wiring

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - chore(sdk): update async subagent middleware for agent protocol

- [#404](https://github.com/langchain-ai/deepagentsjs/pull/404) [`ca5cc0a`](https://github.com/langchain-ai/deepagentsjs/commit/ca5cc0acfbbeec08efd4f3aa651bdbefd2008518) Thanks [@hntrl](https://github.com/hntrl)! - fix(sdk): AsyncTask updatedAt field doesn't update on task status changes

## 1.8.8

### Patch Changes

- [#395](https://github.com/langchain-ai/deepagentsjs/pull/395) [`92b2657`](https://github.com/langchain-ai/deepagentsjs/commit/92b26577b81979636222eb77e938650e2e4d752c) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): bump langchain deps

## 1.8.7

### Patch Changes

- [#357](https://github.com/langchain-ai/deepagentsjs/pull/357) [`2de4302`](https://github.com/langchain-ai/deepagentsjs/commit/2de43020032722d5951a22b2411aa38ea6e5bd1c) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): evict large HumanMessages to filesystem

- [#390](https://github.com/langchain-ai/deepagentsjs/pull/390) [`9301a9e`](https://github.com/langchain-ai/deepagentsjs/commit/9301a9efcc86abb7a5225d153770e293ebaa54e8) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): update langchain packages

## 1.8.6

### Patch Changes

- [#362](https://github.com/langchain-ai/deepagentsjs/pull/362) [`028f2f8`](https://github.com/langchain-ai/deepagentsjs/commit/028f2f818f9c4f95e71308fbdc80d035f0709224) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): extend BackendFactory and make it async

- [#381](https://github.com/langchain-ai/deepagentsjs/pull/381) [`8e6a283`](https://github.com/langchain-ai/deepagentsjs/commit/8e6a28316b8a1cf620192312917a9fd43aa8693c) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): support ttl for LS sandbox

## 1.8.5

### Patch Changes

- [#330](https://github.com/langchain-ai/deepagentsjs/pull/330) [`140e9ef`](https://github.com/langchain-ai/deepagentsjs/commit/140e9ef5176776261ddc0775d1858eb1374a20cb) Thanks [@maahir30](https://github.com/maahir30)! - fix(deepagents): throw on built-in tool collision
  - `createDeepAgent` now throws at construction time if any user-supplied tool name collides with a built-in tool (`ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`, `execute`, `task`, `write_todos`). Previously, colliding tools silently shadowed the built-in, causing cryptic schema-validation errors at runtime.

- [#335](https://github.com/langchain-ai/deepagentsjs/pull/335) [`3254f71`](https://github.com/langchain-ai/deepagentsjs/commit/3254f71708de076fb1e17f5065b45318394d0c9e) Thanks [@pawel-twardziak](https://github.com/pawel-twardziak)! - fix(deepagents): remove orphaned ToolMessages for Gemini compatibility

- [#336](https://github.com/langchain-ai/deepagentsjs/pull/336) [`2b76272`](https://github.com/langchain-ai/deepagentsjs/commit/2b76272e9c435b5e23bede7cd79ab4ba8efae2c8) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): use `crypto.randomUUID()` instead of uuid

- [#331](https://github.com/langchain-ai/deepagentsjs/pull/331) [`759fe19`](https://github.com/langchain-ai/deepagentsjs/commit/759fe19a776eb0befb55d83b1030824c28704a32) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): reorder middleware so prompt caching and memory run last

  Move `anthropicPromptCachingMiddleware` and `memoryMiddleware` after all static and user-supplied middleware. This ensures that updates to memory contents do not invalidate Anthropic prompt caches.

- [#332](https://github.com/langchain-ai/deepagentsjs/pull/332) [`3ff382e`](https://github.com/langchain-ai/deepagentsjs/commit/3ff382e2ba0aa3ffa1f7431eec5bdf908075fa74) Thanks [@maahir30](https://github.com/maahir30)! - improve condition for checking sandbox backends

- [#324](https://github.com/langchain-ai/deepagentsjs/pull/324) [`cb352a0`](https://github.com/langchain-ai/deepagentsjs/commit/cb352a0412f2cf66109f7fbe63c65b7d14b0df88) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagent): add LangSmithSandbox

## 1.8.4

### Patch Changes

- [#290](https://github.com/langchain-ai/deepagentsjs/pull/290) [`ab4a515`](https://github.com/langchain-ai/deepagentsjs/commit/ab4a515f37cc166cb5015afa3617f625b343bcbb) Thanks [@maahir30](https://github.com/maahir30)! - Add static structured output to subagent response

- [#289](https://github.com/langchain-ai/deepagentsjs/pull/289) [`5a4df6c`](https://github.com/langchain-ai/deepagentsjs/commit/5a4df6c050284e6024229ece108d58bcff3fdc66) Thanks [@alvedder](https://github.com/alvedder)! - fix(deepagents): move uuid from devDependencies to dependencies

- [#317](https://github.com/langchain-ai/deepagentsjs/pull/317) [`01da088`](https://github.com/langchain-ai/deepagentsjs/commit/01da08863acd74da303b78950050f3df850216fe) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents, quickjs): read store from runtime/config.store instead of config.configurable

  The filesystem middleware was reading the store from `request.config.store` (with a `@ts-expect-error`) and the QuickJS middleware from `config.configurable.__pregel_store`. Both now use the properly typed paths: `request.runtime.store` and `config.store` respectively.

## 1.8.3

### Patch Changes

- [#305](https://github.com/langchain-ai/deepagentsjs/pull/305) [`7ffb0b6`](https://github.com/langchain-ai/deepagentsjs/commit/7ffb0b637524ec5469adde419f2ef309d2d78356) Thanks [@tanushree-sharma](https://github.com/tanushree-sharma)! - Add LangSmith integration metadata to deepagentsjs

## 1.8.2

### Patch Changes

- [#261](https://github.com/langchain-ai/deepagentsjs/pull/261) [`454fa26`](https://github.com/langchain-ai/deepagentsjs/commit/454fa268041a5ad08af2eff991102079e5d5d50b) Thanks [@hntrl](https://github.com/hntrl)! - fix(subagents): support PTC invocation of task tool

  Task tool now returns plain string when invoked without a tool call ID (i.e. via programmatic tool calling inside the REPL), instead of throwing.

- [#286](https://github.com/langchain-ai/deepagentsjs/pull/286) [`5f499ed`](https://github.com/langchain-ai/deepagentsjs/commit/5f499ed5af8aeab21dfe7a596a7339eef374d92a) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - fix: delegate CompositeBackend.id to default sandbox backend

- [#281](https://github.com/langchain-ai/deepagentsjs/pull/281) [`1b8bde9`](https://github.com/langchain-ai/deepagentsjs/commit/1b8bde902f071803781761c48a7d3f3c0fec5578) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - fix: add truncation to grep/glob/ls tool results

- [#285](https://github.com/langchain-ai/deepagentsjs/pull/285) [`5af9514`](https://github.com/langchain-ai/deepagentsjs/commit/5af9514ac4f51a909f202eacaabbc13972978791) Thanks [@colifran](https://github.com/colifran)! - fix(deepagents): prompt caching with anthropic models results in higher than expected cache miss rates

## 1.8.1

### Patch Changes

- [#227](https://github.com/langchain-ai/deepagentsjs/pull/227) [`a553936`](https://github.com/langchain-ai/deepagentsjs/commit/a553936c5350ed148282533539491452d8815db2) Thanks [@christian-bromann](https://github.com/christian-bromann)! - docs(deepagents): add streaming examples

- [`d8cb607`](https://github.com/langchain-ai/deepagentsjs/commit/d8cb607e01ffd1b7d1970b29908c401c5154695a) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): filter invalid content blocks from subagent ToolMessage

- [#250](https://github.com/langchain-ai/deepagentsjs/pull/250) [`4bcc9d4`](https://github.com/langchain-ai/deepagentsjs/commit/4bcc9d46cff0d59b113034a42eede0040d4d8ba4) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): fix OOM in conversation history offloading

- [#248](https://github.com/langchain-ai/deepagentsjs/pull/248) [`20c7df0`](https://github.com/langchain-ai/deepagentsjs/commit/20c7df08685754f88b5605fa426e9a07694f9a2c) Thanks [@hntrl](https://github.com/hntrl)! - fix(deepagents): preserve ToolMessage metadata when evicting large outputs

- [#244](https://github.com/langchain-ai/deepagentsjs/pull/244) [`9e04404`](https://github.com/langchain-ai/deepagentsjs/commit/9e04404df2c64528e38d7c77e71bd7226e062fd5) Thanks [@hntrl](https://github.com/hntrl)! - Add `namespace` option to `StoreBackend` for custom store namespace isolation.
  - `StoreBackend` now accepts an optional `{ namespace: string[] }` to control where files are stored in the LangGraph store
  - Enables user-scoped, org-scoped, or any custom isolation pattern when combined with the `backend` factory on `createDeepAgent`
  - Namespace components are validated to prevent wildcard/glob injection
  - Defaults to `["filesystem"]` (or `[assistantId, "filesystem"]` when `assistantId` is set) for backwards compatibility
  - Added integration tests verifying store propagation via invoke config (cloud deployment simulation)

## 1.8.0

### Minor Changes

- [#236](https://github.com/langchain-ai/deepagentsjs/pull/236) [`357a092`](https://github.com/langchain-ai/deepagentsjs/commit/357a092b31a991c57a87bf156c94042a7de70423) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagents): add local shell backend

### Patch Changes

- [#230](https://github.com/langchain-ai/deepagentsjs/pull/230) [`a762b91`](https://github.com/langchain-ai/deepagentsjs/commit/a762b91e7a304edc0ad3114a12d78e534f701c1d) Thanks [@alvedder](https://github.com/alvedder)! - chore(deepagents): re-export createSummarizationMiddleware

- [#234](https://github.com/langchain-ai/deepagentsjs/pull/234) [`199c86c`](https://github.com/langchain-ai/deepagentsjs/commit/199c86c013c97fb193fd8f58220c9969fc26da08) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): update summarization behavior

- [#223](https://github.com/langchain-ai/deepagentsjs/pull/223) [`bfa843d`](https://github.com/langchain-ai/deepagentsjs/commit/bfa843d4fe8df5f735307f18ab256098e518c929) Thanks [@maahir30](https://github.com/maahir30)! - fix(deepagents): prevent write_file crash when model omits content
  - Default the content parameter to an empty string so a missing argument doesn't crash the entire agent run via Zod validation failure.

## 1.7.6

### Patch Changes

- [#218](https://github.com/langchain-ai/deepagentsjs/pull/218) [`ae70fa4`](https://github.com/langchain-ai/deepagentsjs/commit/ae70fa400eb3b9710f7917467574d6e08b6583aa) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): pass on subagent name

- [#222](https://github.com/langchain-ai/deepagentsjs/pull/222) [`163c135`](https://github.com/langchain-ai/deepagentsjs/commit/163c1357e8d865dafed181907544ed03b476b650) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): unwrap responseFormat strategy types so structuredResponse is correctly typed

## 1.7.5

### Patch Changes

- [#211](https://github.com/langchain-ai/deepagentsjs/pull/211) [`adce96c`](https://github.com/langchain-ai/deepagentsjs/commit/adce96c7c7a99fd37a2ebbd850984b0793e1f8b4) Thanks [@hntrl](https://github.com/hntrl)! - fix(skills): improve skills middleware input validation and add annotations

  Port of Python PR #1189. Hardens `parseSkillMetadataFromContent` with stricter
  coercion/trimming for all YAML fields, adds Unicode lowercase support in
  `validateSkillName`, validates and truncates compatibility length, handles
  `allowed-tools` as YAML list or space-delimited string, and shows
  license/compatibility annotations in the system prompt skill listing.

- [#210](https://github.com/langchain-ai/deepagentsjs/pull/210) [`2eea576`](https://github.com/langchain-ai/deepagentsjs/commit/2eea576809f5f89ec29ba9f9425f9a113e6db365) Thanks [@hntrl](https://github.com/hntrl)! - refactor(summarization): state rework, move to wrap pattern

  Refactors `createSummarizationMiddleware` to use the `wrapModelCall` hook instead of `beforeModel`. Instead of rewriting LangGraph state with `RemoveMessage(REMOVE_ALL_MESSAGES)` on each summarization, the middleware now tracks a `SummarizationEvent` in private state and reconstructs the effective message list on each call, avoiding full state rewrites. Supports chained summarizations with correct cutoff index progression.

## 1.7.4

### Patch Changes

- [#208](https://github.com/langchain-ai/deepagentsjs/pull/208) [`4ea1858`](https://github.com/langchain-ai/deepagentsjs/commit/4ea18587a3799a1cffcfa706ae00c5b9a89040b3) Thanks [@antonnak](https://github.com/antonnak)! - fix(skills): use systemMessage.concat() instead of systemPrompt string in SkillsMiddleware

  Aligns SkillsMiddleware.wrapModelCall with FilesystemMiddleware and SubAgentMiddleware
  by using request.systemMessage.concat() instead of request.systemPrompt string concatenation.
  This preserves SystemMessage content blocks including cache_control annotations for
  Anthropic prompt caching.

## 1.7.3

### Patch Changes

- [#200](https://github.com/langchain-ai/deepagentsjs/pull/200) [`a837eac`](https://github.com/langchain-ai/deepagentsjs/commit/a837eacb8145b3c5467c56d18946cf7ae1ddb69f) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - fix: normalize path handling for cross-platform compatibility

- [#201](https://github.com/langchain-ai/deepagentsjs/pull/201) [`3f30ba7`](https://github.com/langchain-ai/deepagentsjs/commit/3f30ba7e1dc20ec8c892838392b2df6a2c4155ac) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): cross-platform shell commands for Alpine/BusyBox and macOS

  The BaseSandbox shell commands for lsInfo, globInfo, and grepRaw now work across three environments via runtime detection:
  - GNU Linux (Ubuntu, Debian): uses find -printf for efficient metadata listing
  - BusyBox / Alpine: uses find -exec sh -c with stat -c for size/mtime and POSIX test builtins for file type detection
  - BSD / macOS: uses find -exec stat -f as a fallback

## 1.7.2

### Patch Changes

- [#197](https://github.com/langchain-ai/deepagentsjs/pull/197) [`e4b5892`](https://github.com/langchain-ai/deepagentsjs/commit/e4b5892b0e171cf33b75c8e2c93665ce97f87638) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): runtime agnostic sandbox operations

## 1.7.1

### Patch Changes

- [#194](https://github.com/langchain-ai/deepagentsjs/pull/194) [`731b01e`](https://github.com/langchain-ai/deepagentsjs/commit/731b01ed172dd4cbc0fa45f0189723ad6890f366) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): polish sandbox interfaces

## 1.7.0

### Minor Changes

- [#165](https://github.com/langchain-ai/deepagentsjs/pull/165) [`988b44c`](https://github.com/langchain-ai/deepagentsjs/commit/988b44c129277dea526ba48c56bb34ebf098614d) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat: add SandboxProvider abstraction

- [`b5e719c`](https://github.com/langchain-ai/deepagentsjs/commit/b5e719c8aacb1eac74560ac46bc1604d6733b36b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagents): support skills in subagents

### Patch Changes

- [`b5e719c`](https://github.com/langchain-ai/deepagentsjs/commit/b5e719c8aacb1eac74560ac46bc1604d6733b36b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - chore: migrate to use SystemMessage and add tests for filesystem middleware

- [`b5e719c`](https://github.com/langchain-ai/deepagentsjs/commit/b5e719c8aacb1eac74560ac46bc1604d6733b36b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): grep should perform literal search instead of regex (

- [`b5e719c`](https://github.com/langchain-ai/deepagentsjs/commit/b5e719c8aacb1eac74560ac46bc1604d6733b36b) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(summarization): resolve fraction trigger bug by using model profile for maxInputTokens

## 1.6.3

### Patch Changes

- [#178](https://github.com/langchain-ai/deepagentsjs/pull/178) [`9f77da4`](https://github.com/langchain-ai/deepagentsjs/commit/9f77da472360dcf0554f468fd15a9e25ab649cd5) Thanks [@JadenKim-dev](https://github.com/JadenKim-dev)! - refactor: migrate memory middleware to use SystemMessage

- [#183](https://github.com/langchain-ai/deepagentsjs/pull/183) [`063436e`](https://github.com/langchain-ai/deepagentsjs/commit/063436e0a023d288698da4ba7d5d2776e20b4f8d) Thanks [@hntrl](https://github.com/hntrl)! - feat: set default recursionLimit to 10k

## 1.6.2

### Patch Changes

- [#169](https://github.com/langchain-ai/deepagentsjs/pull/169) [`e6d895b`](https://github.com/langchain-ai/deepagentsjs/commit/e6d895bdf9835701153a95cbec0c0763de78cd6a) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(middleware): avoid unnecessary REMOVE_ALL_MESSAGES in PatchToolCallsMiddleware

- [#160](https://github.com/langchain-ai/deepagentsjs/pull/160) [`e4f9f8d`](https://github.com/langchain-ai/deepagentsjs/commit/e4f9f8d8c835dee073c5fc271cbaac1ad90a9647) Thanks [@maahir30](https://github.com/maahir30)! - fix(skills): properly restore skills from StateBackend checkpoint
  - Add `files` channel to `SkillsStateSchema` for StateBackend integration
  - Fix skills restoration check to require non-empty array instead of just non-null
  - Export `FileDataSchema` from fs middleware for reuse

- [`b3cf8e3`](https://github.com/langchain-ai/deepagentsjs/commit/b3cf8e391d98f47f1fb2ee339f775bdf05356123) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): handle empty oldString in performStringReplacement

- [#159](https://github.com/langchain-ai/deepagentsjs/pull/159) [`0fe09a5`](https://github.com/langchain-ai/deepagentsjs/commit/0fe09a51ded895e93973d6d12e8cbd56747fd31d) Thanks [@maahir30](https://github.com/maahir30)! - fix(deepagents): fix memoryMiddleware for statebacken
  - Export FileDataSchema for reuse.
  - Add files to MemoryStateSchema via StateSchema/ReducedValue.
  - Add StateBackend memory tests mirroring skills flow.

- [#172](https://github.com/langchain-ai/deepagentsjs/pull/172) [`c674c61`](https://github.com/langchain-ai/deepagentsjs/commit/c674c619cdee057c5e0d6d7237f61f70886cf193) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): prevent infinite loop when read_file returns large content

- [`0b65b09`](https://github.com/langchain-ai/deepagentsjs/commit/0b65b09864e8618860b8ba002412f4239beae2ac) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): copy LICENSE file into published package

## 1.6.1

### Patch Changes

- [`a0f6960`](https://github.com/langchain-ai/deepagentsjs/commit/a0f69609b85327f339fe162c227696e1a618371f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): use new StateSchema to define middleware schemas

## 1.6.0

### Minor Changes

- [`10c4e8b`](https://github.com/langchain-ai/deepagentsjs/commit/10c4e8b6f805cf682daf4227efc2a98372002fa0) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagents): align JS implementation with Python deepagents

## 1.5.1

### Patch Changes

- [#133](https://github.com/langchain-ai/deepagentsjs/pull/133) [`0fa85f6`](https://github.com/langchain-ai/deepagentsjs/commit/0fa85f61695af4ad6cdea4549c798e8219448bbb) Thanks [@christian-bromann](https://github.com/christian-bromann)! - chore(deepagents): update deps

## 1.5.0

### Minor Changes

- [`b3bb68b`](https://github.com/langchain-ai/deepagentsjs/commit/b3bb68bcaee21849ce55d32bc350c02f77b7d5dd) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagents): port backend agnostic skills

- [`b3bb68b`](https://github.com/langchain-ai/deepagentsjs/commit/b3bb68bcaee21849ce55d32bc350c02f77b7d5dd) Thanks [@christian-bromann](https://github.com/christian-bromann)! - feat(deepagents): add MemoryMiddleware for AGENTS.md support

### Patch Changes

- [#125](https://github.com/langchain-ai/deepagentsjs/pull/125) [`06a2631`](https://github.com/langchain-ai/deepagentsjs/commit/06a2631b9e0eeefbcc40c637bad93c96f1c8a092) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): align with Python interfaces

## 1.4.2

### Patch Changes

- [`c77537a`](https://github.com/langchain-ai/deepagentsjs/commit/c77537abeb9d02104c938cdf13b3774cd8b1bd03) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): define type bag to better type extraction

## 1.4.1

### Patch Changes

- [#109](https://github.com/langchain-ai/deepagentsjs/pull/109) [`9043796`](https://github.com/langchain-ai/deepagentsjs/commit/90437968e7fddfe08601eec586f705b7b44e618f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): improve type inference

- [#109](https://github.com/langchain-ai/deepagentsjs/pull/109) [`9043796`](https://github.com/langchain-ai/deepagentsjs/commit/90437968e7fddfe08601eec586f705b7b44e618f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): support SystemMessage as prompt

- [#109](https://github.com/langchain-ai/deepagentsjs/pull/109) [`9043796`](https://github.com/langchain-ai/deepagentsjs/commit/90437968e7fddfe08601eec586f705b7b44e618f) Thanks [@christian-bromann](https://github.com/christian-bromann)! - fix(deepagents): use proper ToolMessage.isInstance

## 1.4.0

### Minor Changes

- [#98](https://github.com/langchain-ai/deepagentsjs/pull/98) [`321ecf3`](https://github.com/langchain-ai/deepagentsjs/commit/321ecf3193be01fd2173123307f43a41f8d2edf5) Thanks [@christian-bromann](https://github.com/christian-bromann)! - chore(deepagents): properly infer types from createAgent, also fix "Channel "files" already exists with a different type." bug

## 1.3.1

### Patch Changes

- 27c4211: Fix 'Channel "files" already exists with a different type.' error due to different schema identity

## 1.3.0

### Minor Changes

- 6b914ba: Add CompiledSubAgent back to `createDeepAgent`
- 94b71fb: Allow passing `metadata` to the resulting ToolMessage when editing or saving a file

## 1.2.0

### Minor Changes

- 73445c2: Add readRaw method to filesystem backend protocol

### Patch Changes

- c346110: Fix warnings being shown when creating deep agent
- 3b3e703: fix(store): make sure `getNamespace` can be overridden

## 1.1.1

### Patch Changes

- dbdef4c: thread config options to subagents

## 1.1.0

### Minor Changes

- 39c64e1: Bumping to 1.1.0 because there was an old published version of 1.0.0 which was deprecated

## 1.0.0

### Major Changes

- bd0d712: Bring deepagentsjs up to date with latest 1.0.0 versions of LangChain and LangGraph. Add pluggable backends as well.

  DeepagentsJS now relies on middleware instead of built in tools.
  createDeepAgent's signature has been brought in line with createAgent's signature from LangChain 1.0.

  createDeepAgent now accepts a `backend` field in which users can specify custom backends for the deep agent filesystem.
