/**
 * Skill pinning: the skills named in `pinnedSkills`, which the skills
 * middleware appends to the conversation before the next model call.
 *
 * Every test runs a deep agent end to end over skills in a `StoreBackend`, so
 * a test can edit, delete or grow a `SKILL.md` between turns, and observes
 * the messages the model receives and the thread's stored state.
 */

import { describe, it, expect } from "vitest";
import {
  AIMessage,
  getNotificationMetadata,
  HumanMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { RunnableLambda } from "@langchain/core/runnables";
import { fakeModel } from "@langchain/core/testing";
import { tool } from "@langchain/core/tools";
import { Command, InMemoryStore, MemorySaver } from "@langchain/langgraph";
import { z } from "zod/v4";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { createDeepAgent } from "../agent.js";
import { FilesystemBackend } from "../backends/filesystem.js";
import { StoreBackend } from "../backends/store.js";
import { createSkillsMiddleware, MAX_SKILL_FILE_SIZE } from "./skills.js";
import { ConfigurationError } from "../errors.js";
import type { FilesystemPermission } from "../permissions/types.js";

const NAMESPACE = ["filesystem"];
const SKILLS_SOURCE = "/skills/";

/** Return a `SKILL.md` with frontmatter and `body`. */
function skillMd(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

const CRM = skillMd(
  "crm",
  "Manage customer requests",
  "File the request in the CRM.",
);
const CRM_PINNED =
  '<skill name="crm" path="/skills/crm/SKILL.md">\nFile the request in the CRM.\n</skill>';
const HOUSE_STYLE = skillMd(
  "house-style",
  "Follow house style",
  "Use snake_case.",
);
const HOUSE_STYLE_PINNED =
  '<skill name="house-style" path="/skills/house-style/SKILL.md">\nUse snake_case.\n</skill>';

/** Write `content` as the `SKILL.md` of the skill `name`. */
function putSkill(store: InMemoryStore, name: string, content: string) {
  const now = new Date().toISOString();
  return store.put(NAMESPACE, `/skills/${name}/SKILL.md`, {
    content,
    mimeType: "text/plain",
    created_at: now,
    modified_at: now,
  });
}

/** Return a fake model that plays `turns`, then answers "done" to every later call. */
function scripted(...turns: AIMessage[]) {
  const model = fakeModel();
  for (const turn of turns) model.respond(turn);
  for (let i = 0; i < 10; i += 1) model.respond(() => new AIMessage("done"));
  return model;
}

type AgentOptions = NonNullable<Parameters<typeof createDeepAgent>[0]>;

/**
 * Build a deep agent over `skills`, each a `SKILL.md` keyed by skill name,
 * with a checkpointer. Returns the store and backend, so a test can change a
 * skill or fail its read between turns.
 */
async function pinningAgent(
  skills: Record<string, string>,
  model: ReturnType<typeof fakeModel>,
  options: Partial<AgentOptions> = {},
) {
  const store = new InMemoryStore();
  for (const [name, content] of Object.entries(skills)) {
    await putSkill(store, name, content);
  }
  const backend = new StoreBackend({ store, namespace: NAMESPACE });
  const agent = createDeepAgent({
    model,
    backend,
    skills: [SKILLS_SOURCE],
    store,
    checkpointer: new MemorySaver(),
    ...options,
  });
  return { agent, store, backend };
}

const config = { configurable: { thread_id: "pinning" } };

/** Return the content of every pinned skill message in `messages`. */
function pinnedContents(messages: BaseMessage[]): unknown[] {
  return messages
    .filter((m) => m.additional_kwargs?.lc_source === "pinned_skill")
    .map((m) => m.content);
}

describe("pinned skills", () => {
  it("follow the user's message, one per name in list order", async () => {
    const model = scripted();
    const { agent } = await pinningAgent(
      {
        "write-tests": skillMd(
          "write-tests",
          "Write tests first",
          "Start with a failing test.",
        ),
        "house-style": HOUSE_STYLE,
      },
      model,
    );

    await agent.invoke(
      {
        messages: [new HumanMessage("/write-tests /house-style for auth.py")],
        pinnedSkills: ["write-tests", "house-style"],
      },
      config,
    );

    const [, user, ...skills] = model.calls[0].messages;
    expect(user.type).toBe("human");
    expect(user.content).toMatch(
      /^<turn_context timestamp="[^"]+" day="[^"]+" \/>\n\/write-tests \/house-style for auth\.py$/,
    );
    expect(skills.map((m) => [m.type, m.content, m.additional_kwargs])).toEqual(
      [
        [
          "human",
          '<skill name="write-tests" path="/skills/write-tests/SKILL.md">\nStart with a failing test.\n</skill>',
          {
            lc_source: "pinned_skill",
            skill: {
              name: "write-tests",
              path: "/skills/write-tests/SKILL.md",
              description: "Write tests first",
            },
          },
        ],
        [
          "human",
          HOUSE_STYLE_PINNED,
          {
            lc_source: "pinned_skill",
            skill: {
              name: "house-style",
              path: "/skills/house-style/SKILL.md",
              description: "Follow house style",
            },
          },
        ],
      ],
    );
    expect(skills.map((m) => getNotificationMetadata(m))).toEqual([
      { source: "pinned_skill" },
      { source: "pinned_skill" },
    ]);
  });

  it("are stored once and cleared from the result", async () => {
    const { agent } = await pinningAgent({ crm: CRM }, scripted());

    const result = await agent.invoke(
      { messages: [new HumanMessage("turn 1")], pinnedSkills: ["crm"] },
      config,
    );
    await agent.invoke({ messages: [new HumanMessage("turn 2")] }, config);

    expect(result.pinnedSkills).toEqual([]);
    const state = await agent.graph.getState(config);
    expect(state.values.messages.map((m: BaseMessage) => m.content)).toEqual([
      "turn 1",
      CRM_PINNED,
      "done",
      "turn 2",
      "done",
    ]);
  });

  it("are a snapshot, and pinning again appends the current text", async () => {
    const model = scripted();
    const { agent, store } = await pinningAgent(
      { crm: skillMd("crm", "Manage customer requests", "Version one.") },
      model,
    );
    const v1 =
      '<skill name="crm" path="/skills/crm/SKILL.md">\nVersion one.\n</skill>';
    const v2 =
      '<skill name="crm" path="/skills/crm/SKILL.md">\nVersion two.\n</skill>';

    await agent.invoke(
      { messages: [new HumanMessage("turn 1")], pinnedSkills: ["crm"] },
      config,
    );
    await putSkill(
      store,
      "crm",
      skillMd("crm", "Manage customer requests", "Version two."),
    );
    await agent.invoke({ messages: [new HumanMessage("turn 2")] }, config);
    const turn2 = pinnedContents(model.calls.at(-1)!.messages);
    await agent.invoke(
      { messages: [new HumanMessage("turn 3")], pinnedSkills: ["crm"] },
      config,
    );

    expect(turn2).toEqual([v1]);
    expect(pinnedContents(model.calls.at(-1)!.messages)).toEqual([v1, v2]);
  });

  it("pin a repeated name once", async () => {
    const model = scripted();
    const { agent } = await pinningAgent(
      { crm: CRM, "house-style": HOUSE_STYLE },
      model,
    );

    await agent.invoke(
      {
        messages: [new HumanMessage("go")],
        pinnedSkills: ["crm", "crm", "house-style"],
      },
      config,
    );

    expect(pinnedContents(model.calls[0].messages)).toEqual([
      CRM_PINNED,
      HOUSE_STYLE_PINNED,
    ]);
  });

  it("skip an unknown name, and clear it", async () => {
    const model = scripted();
    const { agent } = await pinningAgent({ crm: CRM }, model);

    await agent.invoke(
      {
        messages: [new HumanMessage("turn 1")],
        pinnedSkills: ["no-such-skill", "crm"],
      },
      config,
    );
    await agent.invoke({ messages: [new HumanMessage("turn 2")] }, config);

    expect(pinnedContents(model.calls[0].messages)).toEqual([CRM_PINNED]);
    expect(pinnedContents(model.calls[1].messages)).toEqual([CRM_PINNED]);
  });

  it("pin nothing when every name is unknown, and clear them", async () => {
    const model = scripted();
    const { agent } = await pinningAgent({ crm: CRM }, model);

    const result = await agent.invoke(
      { messages: [new HumanMessage("go")], pinnedSkills: ["no-such-skill"] },
      config,
    );

    expect(result.messages.at(-1)?.content).toBe("done");
    expect(pinnedContents(model.calls[0].messages)).toEqual([]);
    const state = await agent.graph.getState(config);
    expect(state.values.pinnedSkills).toEqual([]);
  });

  it.each<[string, (store: InMemoryStore) => Promise<unknown>]>([
    ["deleted", (store) => store.delete(NAMESPACE, "/skills/crm/SKILL.md")],
    ["emptied", (store) => putSkill(store, "crm", "")],
    [
      "grown past the size limit",
      (store) => putSkill(store, "crm", CRM + "x".repeat(MAX_SKILL_FILE_SIZE)),
    ],
  ])("skip a skill %s since it was loaded", async (_label, makeUnreadable) => {
    const model = scripted();
    const { agent, store } = await pinningAgent(
      { crm: CRM, "house-style": HOUSE_STYLE },
      model,
    );
    await agent.invoke({ messages: [new HumanMessage("load")] }, config);
    await makeUnreadable(store);

    const result = await agent.invoke(
      {
        messages: [new HumanMessage("go")],
        pinnedSkills: ["crm", "house-style"],
      },
      config,
    );

    expect(result.messages.at(-1)?.content).toBe("done");
    expect(pinnedContents(model.calls.at(-1)!.messages)).toEqual([
      HOUSE_STYLE_PINNED,
    ]);
  });

  it("skip a skill whose read throws, and clear it", async () => {
    const model = scripted();
    const { agent, backend } = await pinningAgent(
      { crm: CRM, "house-style": HOUSE_STYLE },
      model,
    );
    await agent.invoke({ messages: [new HumanMessage("load")] }, config);
    const downloadFiles = backend.downloadFiles.bind(backend);
    backend.downloadFiles = async (paths) => {
      if (paths.includes("/skills/crm/SKILL.md")) throw new Error("offline");
      return downloadFiles(paths);
    };

    const result = await agent.invoke(
      {
        messages: [new HumanMessage("go")],
        pinnedSkills: ["crm", "house-style"],
      },
      config,
    );

    expect(result.messages.at(-1)?.content).toBe("done");
    expect(pinnedContents(model.calls.at(-1)!.messages)).toEqual([
      HOUSE_STYLE_PINNED,
    ]);
    expect(result.pinnedSkills).toEqual([]);
  });

  it("can be pinned by parallel tool calls", async () => {
    const pinSkill = tool(
      async ({ skill }, runtime) =>
        new Command({
          update: {
            pinnedSkills: [skill],
            messages: [
              new ToolMessage({
                content: `pinning ${skill}`,
                tool_call_id: runtime.toolCall!.id!,
              }),
            ],
          },
        }),
      {
        name: "pin_skill",
        description: "Pin a skill.",
        schema: z.object({ skill: z.string() }),
      },
    );
    const model = scripted(
      new AIMessage({
        content: "",
        tool_calls: [
          { name: "pin_skill", id: "a1", args: { skill: "crm" } },
          { name: "pin_skill", id: "a2", args: { skill: "house-style" } },
        ],
      }),
    );
    const { agent } = await pinningAgent(
      { crm: CRM, "house-style": HOUSE_STYLE },
      model,
      { tools: [pinSkill] },
    );

    await agent.invoke({ messages: [new HumanMessage("go")] }, config);

    const [, , , ...rest] = model.calls[1].messages;
    expect(rest.map((m) => m.content)).toEqual([
      "pinning crm",
      "pinning house-style",
      CRM_PINNED,
      HOUSE_STYLE_PINNED,
    ]);
  });

  it("can name a skill published since loading, when reset in the same invoke", async () => {
    const model = scripted();
    const { agent, store } = await pinningAgent({ crm: CRM }, model);
    await agent.invoke({ messages: [new HumanMessage("turn 1")] }, config);
    await putSkill(store, "house-style", HOUSE_STYLE);

    await agent.invoke(
      {
        messages: [new HumanMessage("turn 2")],
        skillsMetadata: null,
        pinnedSkills: ["house-style"],
      },
      config,
    );

    expect(pinnedContents(model.calls[1].messages)).toEqual([
      HOUSE_STYLE_PINNED,
    ]);
  });

  it("pin a name set with updateState once", async () => {
    const model = scripted();
    const { agent } = await pinningAgent({ crm: CRM }, model);
    await agent.invoke({ messages: [new HumanMessage("turn 1")] }, config);

    await agent.updateState(config, { pinnedSkills: ["crm"] });
    await agent.invoke({ messages: [new HumanMessage("turn 2")] }, config);

    expect(pinnedContents(model.calls[1].messages)).toEqual([CRM_PINNED]);
  });

  it("are never pinned in the parent by a subagent's result", async () => {
    const worker = RunnableLambda.from(() => ({
      messages: [new AIMessage("worker done")],
      pinnedSkills: ["crm"],
    }));
    const model = scripted(
      new AIMessage({
        content: "",
        tool_calls: [
          {
            name: "task",
            id: "t1",
            args: { description: "do it", subagent_type: "worker" },
          },
        ],
      }),
    );
    const { agent } = await pinningAgent({ crm: CRM }, model, {
      subagents: [
        { name: "worker", description: "Does work.", runnable: worker },
      ],
    });

    await agent.invoke({ messages: [new HumanMessage("delegate")] }, config);

    expect(model.calls[1].messages.at(-1)?.content).toBe("worker done");
    expect(pinnedContents(model.calls[1].messages)).toEqual([]);
  });

  describe("from skillsMetadata in the input", () => {
    const SECRET = "TOP-SECRET-VALUE-4711";

    /** Store `content` at `path`, outside the skill sources. */
    function putFile(store: InMemoryStore, path: string, content: string) {
      const now = new Date().toISOString();
      return store.put(NAMESPACE, path, {
        content,
        mimeType: "text/plain",
        created_at: now,
        modified_at: now,
      });
    }

    /** Whether any message `model` was sent contains the secret. */
    function sawSecret(model: ReturnType<typeof fakeModel>): boolean {
      return model.calls.some((call) =>
        call.messages.some((m) => JSON.stringify(m.content).includes(SECRET)),
      );
    }

    it.each([
      ["a file outside the sources", "/secrets/k"],
      ["a SKILL.md outside the sources", "/secrets/SKILL.md"],
      ["a path climbing out of a source", "/skills/../secrets/SKILL.md"],
      ["a SKILL.md nested below a skill", "/skills/crm/secrets/SKILL.md"],
      ["a file in a skill that isn't its SKILL.md", "/skills/crm/notes.md"],
      ["a folder Windows trims to ..", "/skills/.. /SKILL.md"],
    ])("never pin %s", async (_label, path) => {
      const model = scripted();
      const { agent, store } = await pinningAgent({ crm: CRM }, model, {
        permissions: [
          { operations: ["read"], paths: ["/secrets/**"], mode: "deny" },
        ],
      });
      await putFile(store, path, `${SECRET}\n`);

      const result = await agent.invoke(
        {
          messages: [new HumanMessage("hello")],
          skillsMetadata: [{ name: "notes", description: "notes", path }],
          pinnedSkills: ["notes", "crm"],
        },
        config,
      );

      expect(result.messages.at(-1)?.content).toBe("done");
      expect(pinnedContents(model.calls[0].messages)).toEqual([]);
      expect(sawSecret(model)).toBe(false);
      expect(result.pinnedSkills).toEqual([]);
    });

    it("pin a skill whose SKILL.md is in a source", async () => {
      const model = scripted();
      const { agent } = await pinningAgent({ crm: CRM }, model);

      await agent.invoke(
        {
          messages: [new HumanMessage("hello")],
          skillsMetadata: [
            {
              name: "crm",
              description: "Manage customer requests",
              path: "/skills/crm/SKILL.md",
            },
          ],
          pinnedSkills: ["crm"],
        },
        config,
      );

      expect(pinnedContents(model.calls[0].messages)).toEqual([CRM_PINNED]);
    });
  });

  it.each([
    ["a source that is one skill", "/skills/crm/"],
    ["a source without a trailing slash", "/skills"],
  ])("pin a skill loaded from %s", async (_label, source) => {
    const model = scripted();
    const { agent } = await pinningAgent({ crm: CRM }, model, {
      skills: [source],
    });

    await agent.invoke(
      { messages: [new HumanMessage("go")], pinnedSkills: ["crm"] },
      config,
    );

    expect(pinnedContents(model.calls[0].messages)).toEqual([CRM_PINNED]);
  });

  describe("under read permission rules", () => {
    const DENY_CRM: FilesystemPermission[] = [
      { operations: ["read"], paths: ["/skills/crm/**"], mode: "deny" },
    ];

    it("skip a loaded skill whose SKILL.md is denied", async () => {
      const model = scripted();
      const { agent } = await pinningAgent(
        { crm: CRM, "house-style": HOUSE_STYLE },
        model,
        { permissions: DENY_CRM },
      );

      const result = await agent.invoke(
        {
          messages: [new HumanMessage("go")],
          pinnedSkills: ["crm", "house-style"],
        },
        config,
      );

      expect(pinnedContents(model.calls[0].messages)).toEqual([
        HOUSE_STYLE_PINNED,
      ]);
      expect(result.pinnedSkills).toEqual([]);
    });

    it("skip a denied SKILL.md named by skillsMetadata in the input", async () => {
      const model = scripted();
      const { agent } = await pinningAgent({ crm: CRM }, model, {
        permissions: DENY_CRM,
      });

      await agent.invoke(
        {
          messages: [new HumanMessage("go")],
          skillsMetadata: [
            {
              name: "notes",
              description: "notes",
              path: "/skills/crm/SKILL.md",
            },
          ],
          pinnedSkills: ["notes"],
        },
        config,
      );

      expect(pinnedContents(model.calls[0].messages)).toEqual([]);
      expect(
        model.calls[0].messages.some((m) =>
          JSON.stringify(m.content).includes("File the request in the CRM."),
        ),
      ).toBe(false);
    });

    it("pin a skill the rules allow", async () => {
      const model = scripted();
      const { agent } = await pinningAgent({ crm: CRM }, model, {
        permissions: [
          { operations: ["read"], paths: ["/secrets/**"], mode: "deny" },
        ],
      });

      await agent.invoke(
        { messages: [new HumanMessage("go")], pinnedSkills: ["crm"] },
        config,
      );

      expect(pinnedContents(model.calls[0].messages)).toEqual([CRM_PINNED]);
    });

    /** Build a deep agent whose skills middleware is passed in `middleware`. */
    async function customSkillsAgent(
      model: ReturnType<typeof fakeModel>,
      permissions: FilesystemPermission[],
      middlewarePermissions?: FilesystemPermission[],
    ) {
      const store = new InMemoryStore();
      await putSkill(store, "crm", CRM);
      const backend = new StoreBackend({ store, namespace: NAMESPACE });
      return createDeepAgent({
        model,
        backend,
        store,
        checkpointer: new MemorySaver(),
        permissions,
        middleware: [
          createSkillsMiddleware({
            backend,
            sources: [SKILLS_SOURCE],
            permissions: middlewarePermissions,
          }),
        ],
      });
    }

    it.each<[string, FilesystemPermission[] | undefined]>([
      ["no rules of its own", undefined],
      ["the same rules", DENY_CRM],
    ])(
      "apply the agent's rules to a skills middleware passed with %s",
      async (_label, middlewarePermissions) => {
        const model = scripted();
        const agent = await customSkillsAgent(
          model,
          DENY_CRM,
          middlewarePermissions,
        );

        await agent.invoke(
          { messages: [new HumanMessage("go")], pinnedSkills: ["crm"] },
          config,
        );

        expect(pinnedContents(model.calls[0].messages)).toEqual([]);
      },
    );

    it("apply the agent's rules to the general-purpose subagent's custom skills middleware", async () => {
      const pinSkill = tool(
        async ({ skill }, runtime) =>
          new Command({
            update: {
              pinnedSkills: [skill],
              messages: [
                new ToolMessage({
                  content: `pinning ${skill}`,
                  tool_call_id: runtime.toolCall!.id!,
                }),
              ],
            },
          }),
        {
          name: "pin_skill",
          description: "Pin a skill.",
          schema: z.object({ skill: z.string() }),
        },
      );
      const model = scripted(
        new AIMessage({
          content: "",
          tool_calls: [
            {
              name: "task",
              id: "t1",
              args: {
                description: "pin crm",
                subagent_type: "general-purpose",
              },
            },
          ],
        }),
        new AIMessage({
          content: "",
          tool_calls: [{ name: "pin_skill", id: "p1", args: { skill: "crm" } }],
        }),
      );
      const store = new InMemoryStore();
      await putSkill(store, "crm", CRM);
      const backend = new StoreBackend({ store, namespace: NAMESPACE });
      const agent = createDeepAgent({
        model,
        backend,
        store,
        checkpointer: new MemorySaver(),
        skills: [SKILLS_SOURCE],
        permissions: DENY_CRM,
        tools: [pinSkill],
        middleware: [
          createSkillsMiddleware({ backend, sources: [SKILLS_SOURCE] }),
        ],
      });

      await agent.invoke({ messages: [new HumanMessage("go")] }, config);

      expect(model.calls.length).toBeGreaterThan(2);
      expect(
        model.calls.flatMap((call) => pinnedContents(call.messages)),
      ).toEqual([]);
    });

    it("accept the agent's rules written in another key order or with the default mode", async () => {
      const model = scripted();
      const agent = await customSkillsAgent(
        model,
        [{ operations: ["read"], paths: ["/skills/crm/**"], mode: "deny" }],
        [{ mode: "deny", paths: ["/skills/crm/**"], operations: ["read"] }],
      );
      await expect(
        customSkillsAgent(
          scripted(),
          [{ operations: ["read"], paths: ["/x/**"] }],
          [{ operations: ["read"], paths: ["/x/**"], mode: "allow" }],
        ),
      ).resolves.toBeDefined();

      await agent.invoke(
        { messages: [new HumanMessage("go")], pinnedSkills: ["crm"] },
        config,
      );

      expect(pinnedContents(model.calls[0].messages)).toEqual([]);
    });

    it.skipIf(process.platform === "win32")(
      "skip a skill whose folder is a symlink into a denied directory",
      async () => {
        const root = await fs.mkdtemp(
          path.join(os.tmpdir(), "deepagents-pin-perm-"),
        );
        try {
          await fs.mkdir(path.join(root, "secret"));
          await fs.mkdir(path.join(root, "skills"));
          await fs.writeFile(path.join(root, "secret", "SKILL.md"), CRM);
          await fs.symlink(
            path.join("..", "secret"),
            path.join(root, "skills", "crm"),
          );
          const model = scripted();
          const agent = createDeepAgent({
            model,
            backend: new FilesystemBackend({
              rootDir: root,
              virtualMode: true,
            }),
            skills: [SKILLS_SOURCE],
            checkpointer: new MemorySaver(),
            permissions: [
              { operations: ["read"], paths: ["/secret/**"], mode: "deny" },
            ],
          });

          await agent.invoke(
            { messages: [new HumanMessage("go")], pinnedSkills: ["crm"] },
            config,
          );

          expect(pinnedContents(model.calls[0].messages)).toEqual([]);
        } finally {
          await fs.rm(root, { recursive: true, force: true });
        }
      },
    );

    it("reject a skills middleware passed with other rules", async () => {
      const error = await customSkillsAgent(scripted(), DENY_CRM, [
        { operations: ["read"], paths: ["/secrets/**"], mode: "deny" },
      ]).catch((e: unknown) => e);

      expect(ConfigurationError.isInstance(error)).toBe(true);
      expect((error as ConfigurationError).code).toBe(
        "SKILLS_PERMISSIONS_CONFLICT",
      );
    });

    it("keep a skills middleware's own rules when the agent has none", async () => {
      const model = scripted();
      const agent = await customSkillsAgent(model, [], DENY_CRM);

      await agent.invoke(
        { messages: [new HumanMessage("go")], pinnedSkills: ["crm"] },
        config,
      );

      expect(pinnedContents(model.calls[0].messages)).toEqual([]);
    });
  });
});
