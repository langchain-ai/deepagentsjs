import { createHarnessProfile } from "../create.js";
import { registerHarnessProfileImpl } from "../registry.js";

/**
 * Model specs that receive the selective delegation profile.
 *
 * Harbor evals showed these models delegating routine work (searches,
 * reviews, checks of their own work) to subagents under the default `task`
 * and general-purpose descriptions, raising cost without improving scores.
 */
export const SELECTIVE_DELEGATION_MODEL_SPECS = [
  "openai:gpt-6.1-sol",
  "fireworks:accounts/fireworks/models/kimi-k3p1-pro",
];

/**
 * `task` tool description; `{available_agents}` is replaced with the list of
 * available subagents.
 */
export const SELECTIVE_TASK_DESCRIPTION = `Launch an ephemeral subagent to handle a well-scoped task.

Available agent types and the tools they have access to:
{available_agents}

Specify subagent_type to select the agent. Usage notes:
- Select an agent according to its description and the user's explicit requirements.
- Launch multiple agents concurrently when their tasks are independent and their write scopes do not conflict, using a single message with multiple tool calls.
- Each invocation is stateless by default: the agent sees only the prompt you give it and returns a single final report. Put sufficient context in the prompt — unless an agent type below says it inherits your conversation instead. State a bounded deliverable, relevant constraints, and the expected result.
- The agent's report is not shown to the user; relay a summary yourself.
- Tell the agent whether to create content, analyze, or only research, since it can't necessarily see the user's intent unless it inherits your conversation, as noted per agent type below.
- If an agent's description says to use it proactively, do so without waiting to be asked.`;

/** General-purpose subagent description shown in the `task` tool listing. */
export const SELECTIVE_GENERAL_PURPOSE_DESCRIPTION =
  "General-purpose agent for substantial, independent work with its own deliverable, " +
  "such as a separate part of the solution that can proceed in parallel with yours. " +
  "Do not delegate reviews, audits, re-derivations, or verification of work you are doing or have done; " +
  "check it yourself with direct tools. " +
  "Do not hand off a phase (research, implementation, testing) of a task you own. " +
  "Prefer direct tools for searches, reading code, small edits, and tightly coupled next steps. " +
  "Complexity or uncertainty is not sufficient reason to delegate. " +
  "This agent has the same capabilities as the main agent.";

/**
 * Register the selective delegation profile for GPT-6.1 Sol and
 * Kimi K3.1 Pro on Fireworks.
 */
export function register(): void {
  const profile = createHarnessProfile({
    toolDescriptionOverrides: { task: SELECTIVE_TASK_DESCRIPTION },
    generalPurposeSubagent: {
      description: SELECTIVE_GENERAL_PURPOSE_DESCRIPTION,
    },
  });
  for (const spec of SELECTIVE_DELEGATION_MODEL_SPECS) {
    registerHarnessProfileImpl(spec, profile);
  }
}
