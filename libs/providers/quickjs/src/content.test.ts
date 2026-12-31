import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { createAgent } from "langchain";
import { describe, expect, it } from "vitest";
import { formatEvalToolResult } from "./content.js";
import { createCodeInterpreterMiddleware } from "./middleware.js";
import { formatReplResult } from "./utils.js";

const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSuoAAAAASUVORK5CYII=";
const langchainImage = { type: "image", data, mimeType: "image/png" };
const pythonImage = { type: "image", base64: data, mime_type: "image/png" };

describe("eval tool image output", () => {
  it("sends an inline image and logs/captions as ordered ToolMessage blocks", async () => {
    const code = `console.log("rendered"); ${JSON.stringify([
      "Before",
      pythonImage,
      "After",
      langchainImage,
    ])}`;
    const model = fakeModel()
      .respond(
        new AIMessage({
          content: "",
          tool_calls: [{ id: "call_eval", name: "eval", args: { code } }],
        }),
      )
      .respond(new AIMessage("Done"));
    const agent = createAgent({
      model,
      middleware: [createCodeInterpreterMiddleware()],
    });
    const result = await agent.invoke({
      messages: [{ role: "user", content: "Show the two images" }],
    });
    const message = result.messages.find(ToolMessage.isInstance);
    expect(message?.tool_call_id).toBe("call_eval");
    expect(message?.content).toEqual([
      { type: "text", text: "rendered" },
      { type: "text", text: "Before" },
      langchainImage,
      { type: "text", text: "After" },
      langchainImage,
    ]);
  });

  it("does not add a filesystem or ambient tool global", async () => {
    const [tool] = createCodeInterpreterMiddleware().tools!;
    expect(
      await tool.invoke({
        code: `[
          typeof fs, typeof readFile, typeof writeFile, typeof require, typeof tools
        ].join(",")`,
      }),
    ).toBe("→ undefined,undefined,undefined,undefined,undefined");
  });

  it("wraps a single inline image without extra text", () => {
    expect(
      formatEvalToolResult({
        ok: true,
        value: pythonImage,
        logs: [],
        logsDroppedChars: 0,
      }),
    ).toEqual([langchainImage]);
  });

  it("caps the combined caption text but not the image data", () => {
    const result = {
      ok: true,
      value: ["abcdef", pythonImage, "ghijkl", "mnop"],
      logs: [],
      logsDroppedChars: 0,
    };
    expect(formatEvalToolResult(result, 10)).toEqual([
      { type: "text", text: "abcdef" },
      langchainImage,
      { type: "text", text: "ghij\n[truncated 2 chars]" },
      { type: "text", text: "\n[truncated 4 chars]" },
    ]);
  });

  it.each([
    { name: "a string", value: "ordinary string" },
    { name: "a string-only array", value: ["strings", "only"] },
    {
      name: "a URL image",
      value: { type: "image", url: "https://example.com/example.png" },
    },
    {
      name: "invalid base64",
      value: { type: "image", base64: "not base64", mime_type: "image/png" },
    },
    {
      name: "an array with unsupported items",
      value: ["caption", pythonImage, { unsupported: true }],
    },
  ])("keeps ordinary REPL formatting for $name", ({ value }) => {
    const result = { ok: true, value, logs: ["log"], logsDroppedChars: 2 };
    expect(formatEvalToolResult(result)).toBe(formatReplResult(result));
  });
});
