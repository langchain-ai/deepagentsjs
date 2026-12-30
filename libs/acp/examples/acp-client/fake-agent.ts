import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";

import {
  agent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";

const sessionId = "local-session";
let cancelPrompt: (() => void) | undefined;

const connection = agent({ name: "local-fake" })
  .onRequest(methods.agent.initialize, ({ params }) => {
    assert(!params.clientCapabilities?.fs?.readTextFile);
    assert(!params.clientCapabilities?.fs?.writeTextFile);
    assert(!params.clientCapabilities?.terminal);
    assert(!params.clientCapabilities?.auth?.terminal);
    return { protocolVersion: PROTOCOL_VERSION };
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    assert.equal(params.cwd, process.cwd());
    assert.deepEqual(params.mcpServers, []);
    return { sessionId };
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    assert.equal(params.sessionId, sessionId);
    assert.deepEqual(params.prompt, [
      { type: "text", text: "Check the local fixture." },
    ]);
    if (process.argv[2] === "--wait-for-cancel") {
      await new Promise<void>((resolve) => {
        cancelPrompt = resolve;
      });
      return { stopReason: "cancelled" };
    }
    const { outcome } = await client.request(
      methods.client.session.requestPermission,
      {
        sessionId,
        toolCall: { toolCallId: "demo", title: "Demo permission" },
        options: [
          { optionId: "allow", kind: "allow_once", name: "Allow" },
          { optionId: "deny", kind: "reject_once", name: "Reject" },
        ],
      },
    );
    assert.deepEqual(outcome, { outcome: "selected", optionId: "deny" });
    for (const text of ["Fixture checked. ", "Permission denied."]) {
      await client.notify(methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      });
    }
    return { stopReason: "end_turn" };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    assert.equal(params.sessionId, sessionId);
    cancelPrompt?.();
  })
  .connect(
    ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
  );

await connection.closed;
