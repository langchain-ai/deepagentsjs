import { describe, expect, it } from "vitest";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import {
  createSubAgentMiddleware,
  DEFAULT_SUBAGENT_PROMPT,
} from "./subagents.js";

function getTaskToolDescription(taskDescription?: string): string {
  const middleware = createSubAgentMiddleware({
    defaultModel: new FakeListChatModel({ responses: [] }),
    defaultTools: [],
    generalPurposeAgent: false,
    taskDescription,
  });
  const tools = (
    middleware as unknown as {
      tools: Array<{ name: string; description: string }>;
    }
  ).tools;
  const taskTool = tools.find((tool) => tool.name === "task");
  if (!taskTool) throw new Error("task tool was not registered");
  return taskTool.description;
}

describe("subagent execution reporting instructions", () => {
  it("tells the default subagent not to claim unverified execution", () => {
    expect(DEFAULT_SUBAGENT_PROMPT).toContain(
      "Never claim that you ran a command, program, test, or other operation " +
        "unless an available execution tool actually ran and " +
        "returned its result.",
    );
    expect(DEFAULT_SUBAGENT_PROMPT).toContain(
      "Label output derived by reading code or calculating manually " +
        "as inferred or predicted",
    );
  });

  it("preserves execution limits from subagent reports", () => {
    const description = getTaskToolDescription();
    expect(description).toContain(
      "A subagent report is not proof that an operation ran.",
    );
    expect(description).toContain(
      "Preserve any stated limitation, failed execution, missing result, " +
        "or uncertainty",
    );
  });

  it("keeps execution requirements with a custom task description", () => {
    const description = getTaskToolDescription(
      "Custom task instructions: {available_agents}",
    );
    expect(description).toContain("Custom task instructions:");
    expect(description).toContain(
      "A subagent report is not proof that an operation ran.",
    );
  });
});
