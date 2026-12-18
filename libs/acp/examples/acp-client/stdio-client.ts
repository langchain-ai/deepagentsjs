import { spawn } from "node:child_process";
import { addAbortListener, once } from "node:events";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";

type TrustedAgent = {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
};

async function untilAborted<T>(pending: Promise<T>, signal: AbortSignal) {
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        listener = addAbortListener(signal, () => reject(signal.reason));
      }),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

export async function delegate(
  config: TrustedAgent,
  task: string,
  parentSignal?: AbortSignal,
): Promise<string> {
  if (!isAbsolute(config.command) || !isAbsolute(config.cwd)) {
    throw new Error("Set an absolute, trusted command and cwd.");
  }
  if (task.length > 8_000) return "ACP task exceeds the 8,000-character limit.";
  const deadline = AbortSignal.timeout(config.timeoutMs);
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, deadline])
    : deadline;
  signal.throwIfAborted();

  const child = spawn(config.command, config.args, {
    cwd: config.cwd,
    env: {},
    shell: false,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout),
  );
  let sessionId: string | undefined;
  let text = "";
  const outputLimit = 8_000;
  const pending = client({ name: "deep-agents-supervisor" })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      const reject = params.options.find(({ kind }) => kind === "reject_once");
      return !signal.aborted && reject
        ? { outcome: { outcome: "selected", optionId: reject.optionId } }
        : { outcome: { outcome: "cancelled" } };
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      const { update } = params;
      if (
        params.sessionId === sessionId &&
        update.sessionUpdate === "agent_message_chunk" &&
        update.content.type === "text"
      ) {
        text += update.content.text.slice(0, outputLimit - text.length);
      }
    })
    .connectWith(stream, async (agent) => {
      const init = await untilAborted(
        agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
        }),
        signal,
      );
      if (init.protocolVersion !== PROTOCOL_VERSION)
        throw new Error("Unsupported ACP protocol version.");
      ({ sessionId } = await untilAborted(
        agent.request(methods.agent.session.new, {
          cwd: config.cwd,
          mcpServers: [],
        }),
        signal,
      ));
      signal.throwIfAborted();

      const prompt = agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: task }],
      });
      try {
        const { stopReason } = await untilAborted(prompt, signal);
        if (stopReason !== "end_turn")
          return `ACP turn stopped: ${stopReason}.`;
        return text.length === outputLimit
          ? `${text}\n[ACP reply capped]`
          : text || "No ACP text response.";
      } catch (error) {
        if (!signal.aborted) throw error;
        const stopped = await Promise.race([
          agent
            .notify(methods.agent.session.cancel, { sessionId })
            .then(() => prompt)
            .catch(() => undefined),
          delay(250, undefined, { ref: false }),
        ]);
        parentSignal?.throwIfAborted();
        return stopped?.stopReason === "cancelled"
          ? "ACP delegation timed out; agent acknowledged cancellation."
          : "ACP delegation timed out.";
      }
    });

  try {
    return await Promise.race([
      pending,
      exited.then(() => {
        throw new Error("ACP agent exited before finishing.");
      }),
    ]);
  } catch (error) {
    parentSignal?.throwIfAborted();
    if (deadline.aborted) return "ACP delegation timed out.";
    throw error;
  } finally {
    if (child.kill("SIGTERM")) {
      const reaped = exited.then(
        () => true,
        () => true,
      );
      if (!(await Promise.race([reaped, delay(250, false, { ref: false })]))) {
        child.kill("SIGKILL");
        await reaped;
      }
    }
  }
}
