import "dotenv/config";
import { ChatAnthropic } from "@langchain/anthropic";
import { HumanMessage } from "@langchain/core/messages";
import { toolErrorMiddleware } from "langchain";
import * as path from "path";

import { createDeepAgent, FilesystemBackend } from "deepagents";

const systemPrompt = `You are an expert coding assistant with access to the real filesystem.

You can read and write files directly to the filesystem in your working directory.
This makes you perfect for real coding tasks that need to persist on disk.

## Workflow

1. Read existing code files to understand the project structure
2. Create new files or edit existing ones as needed
3. Write implementation plans and documentation

## Important

- All files you create are written to the actual filesystem
- Use the current working directory as your workspace
- You can use standard filesystem tools (ls, grep, read_file, write_file, edit_file, delete)
- Files persist after the conversation ends`;

const workspaceDir = path.join(process.cwd(), "workspace");

export const agent = createDeepAgent({
  model: new ChatAnthropic({
    model: "claude-sonnet-5-5",
  }),
  systemPrompt,
  backend: new FilesystemBackend({
    rootDir: workspaceDir,
    virtualMode: true,
  }),
  middleware: [
    toolErrorMiddleware({
      tools: ["grep"],
      onError(error) {
        // Let the model narrow its search without exposing the host path.
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error.code === "EACCES" || error.code === "EPERM")
        ) {
          return "Permission denied. Try searching a different directory.";
        }
        return undefined;
      },
    }),
  ],
});

async function main() {
  // With an unreadable subdirectory in workspace/, inspect the grep ToolMessage in the trace.
  await agent.invoke(
    {
      messages: [
        new HumanMessage(
          "Use grep to look for an existing email validator first. If a directory is unreadable, continue in a directory you can access. If you find no validator, create a simple one in TypeScript.",
        ),
      ],
    },
    { recursionLimit: 50 },
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
