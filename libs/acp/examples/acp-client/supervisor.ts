import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { RunnableLambda, type RunnableConfig } from "@langchain/core/runnables";
import { createDeepAgent } from "deepagents";

import { delegate } from "./stdio-client.ts";

class ScriptedSupervisor extends BaseChatModel {
  _llmType() {
    return "local-acp-demo";
  }

  bindTools() {
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const last = messages.at(-1);
    const reply = ToolMessage.isInstance(last)
      ? new AIMessage(`Supervisor received: ${last.text}`)
      : new AIMessage({
          content: "",
          tool_calls: [
            {
              name: "task",
              args: {
                subagent_type: "local-reviewer",
                description: "Check the local fixture.",
              },
              id: "acp-demo-task",
            },
          ],
        });
    return { generations: [{ text: reply.text, message: reply }] };
  }
}

process.env.LANGSMITH_TRACING = "false";
const timeoutSmoke = process.argv.includes("--timeout");
const cwd = await mkdtemp(join(tmpdir(), "deep-agents-acp-"));
const trustedAgent = {
  command: process.execPath,
  args: [
    fileURLToPath(new URL("./fake-agent.ts", import.meta.url)),
    ...(timeoutSmoke ? ["--wait-for-cancel"] : []),
  ],
  cwd: await realpath(cwd),
  timeoutMs: timeoutSmoke ? 2_000 : 5_000,
};
const abort = new AbortController();
const interrupt = () => abort.abort(new Error("Interrupted by user."));
process.once("SIGINT", interrupt);

try {
  const supervisor = createDeepAgent({
    model: new ScriptedSupervisor({}),
    subagents: [
      {
        name: "local-reviewer",
        description: "Checks the local fixture using a trusted ACP agent.",
        mode: "isolated",
        runnable: RunnableLambda.from(
          async (
            { messages }: { messages: BaseMessage[] },
            config?: RunnableConfig,
          ) => {
            const task = messages.at(-1);
            assert(HumanMessage.isInstance(task));
            const result = await delegate(
              trustedAgent,
              task.text,
              config?.signal,
            );
            return { messages: [new AIMessage(result)] };
          },
        ),
      },
    ],
  });
  const result = await supervisor.invoke(
    {
      messages: [
        new HumanMessage("Delegate a fixture check, then report the result."),
      ],
    },
    { signal: abort.signal },
  );
  const answer = result.messages.at(-1)?.text;
  assert.equal(
    answer,
    timeoutSmoke
      ? "Supervisor received: ACP delegation timed out; agent acknowledged cancellation."
      : "Supervisor received: Fixture checked. Permission denied.",
  );
  process.stdout.write(`${answer}\n`);
} finally {
  process.removeListener("SIGINT", interrupt);
  await rm(cwd, { recursive: true, force: true });
}
