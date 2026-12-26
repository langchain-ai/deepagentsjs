import {
  createAgent,
  humanInTheLoopMiddleware,
  anthropicPromptCachingMiddleware,
  bedrockPromptCachingMiddleware,
  modelRefusalMiddleware,
  SystemMessage,
  type AgentMiddleware,
} from "langchain";
import type {
  ClientTool,
  ServerTool,
  StructuredTool,
} from "@langchain/core/tools";

import {
  createFilesystemMiddleware,
  createSubAgentMiddleware,
  createPatchToolCallsMiddleware,
  createSummarizationMiddleware,
  createMemoryMiddleware,
  createSkillsMiddleware,
  FILESYSTEM_TOOL_NAMES,
  ASYNC_TASK_TOOL_NAMES,
  type FsToolName,
  type SubAgent,
  createAsyncSubAgentMiddleware,
  isAsyncSubAgent,
  createUnsupportedContentMiddleware,
} from "./middleware/index.js";
import { StateBackend } from "./backends/state.js";
import { ConfigurationError } from "./errors.js";
import { withSkillsPermissions } from "./middleware/skills.js";
import type { FilesystemPermission } from "./permissions/types.js";
import type { SystemPromptConfig } from "./compat.js";
import { InteropZodObject } from "@langchain/core/utils/types";
import { createCacheBreakpointMiddleware } from "./middleware/cache.js";
import { createParentNotifierMiddleware } from "./middleware/parent_notifier.js";
import { createToolExclusionMiddleware } from "./middleware/tool_exclusion.js";
import { mergeMiddleware, mergeMiddlewareStack } from "./middleware/utils.js";
import {
  GENERAL_PURPOSE_SUBAGENT,
  isForkedSubAgent,
  type CompiledSubAgent,
} from "./middleware/subagents.js";
import type { AsyncSubAgent } from "./middleware/async_subagents.js";
import type {
  AnySubAgent,
  CreateDeepAgentParams,
  DeepAgent,
  DeepAgentTypeConfig,
  FlattenSubAgentMiddleware,
  InferOptionalMiddleware,
  InferStructuredResponse,
  SupportedResponseFormat,
} from "./types.js";
/**
 * required for type inference
 */
import type * as _messages from "@langchain/core/messages";
import type * as _langgraph from "@langchain/langgraph";
import type { AnyStateSchema } from "@langchain/langgraph";
import { deepAgentStateSchema } from "./values.js";
import {
  resolveHarnessProfile,
  applyProfilePrompt,
  resolveMiddleware,
  type HarnessProfile,
} from "./profiles/index.js";
import {
  isAnthropicModel,
  getModelProvider,
  getModelIdentifier,
  isBedrockConverseModel,
} from "./utils.js";

type SystemPromptPart = string | SystemMessage;

function normalizeSystemPrompt(
  systemPrompt: SystemPromptPart | SystemPromptConfig | undefined,
): SystemPromptConfig {
  if (systemPrompt === undefined) return {};
  if (
    typeof systemPrompt === "string" ||
    SystemMessage.isInstance(systemPrompt)
  ) {
    return { prefix: systemPrompt };
  }
  return systemPrompt;
}

function assemblePromptParts(
  parts: readonly (SystemPromptPart | null | undefined)[],
): string | SystemMessage {
  const nonEmptyParts = parts.filter(
    (part): part is SystemPromptPart =>
      part != null && (typeof part !== "string" || part.length > 0),
  );
  if (nonEmptyParts.length === 0) return "";
  if (nonEmptyParts.every((part) => typeof part === "string")) {
    return nonEmptyParts.join("\n\n");
  }

  const contentBlocks: SystemMessage["contentBlocks"] = [];
  for (const [index, part] of nonEmptyParts.entries()) {
    if (index > 0) contentBlocks.push({ type: "text", text: "\n\n" });
    if (SystemMessage.isInstance(part))
      contentBlocks.push(...part.contentBlocks);
    else contentBlocks.push({ type: "text", text: part });
  }
  return new SystemMessage({ contentBlocks });
}

const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...FILESYSTEM_TOOL_NAMES,
  ...ASYNC_TASK_TOOL_NAMES,
  "task",
]);

/**
 * Create a Deep Agent.
 *
 * This is the main entry point for building a production-style agent with
 * deepagents. It gives you a strong default runtime (filesystem, tasks,
 * subagents, summarization) and lets you opt into skills, memory,
 * human-in-the-loop interrupts, async subagents, and custom middleware.
 *
 * The runtime is intentionally opinionated: defaults work out of the box, and
 * when you customize behavior, the middleware ordering stays deterministic.
 *
 * @param params Configuration parameters for the agent
 * @returns Deep Agent instance with inferred state/response types
 *
 * @example
 * ```typescript
 * // Custom state from middleware and/or the agent stateSchema param — both are merged
 * const ResearchMiddleware = createMiddleware({
 *   name: "ResearchMiddleware",
 *   stateSchema: z.object({ research: z.string().default("") }),
 * });
 *
 * const agent = createDeepAgent({
 *   middleware: [ResearchMiddleware],
 *   stateSchema: z.object({ author: z.string().default("Me") }),
 * });
 *
 * const result = await agent.invoke({ messages: [...] });
 * // result.research and result.author are properly typed as strings
 * ```
 */
export function createDeepAgent<
  TResponse extends SupportedResponseFormat = SupportedResponseFormat,
  ContextSchema extends InteropZodObject = InteropZodObject,
  const TMiddleware extends readonly AgentMiddleware[] = readonly [],
  const TSubagents extends readonly AnySubAgent[] = readonly [],
  const TTools extends readonly (ClientTool | ServerTool)[] = readonly [],
  TStateSchema extends AnyStateSchema | InteropZodObject | undefined =
    undefined,
  const TSkills extends readonly string[] | undefined = undefined,
>(
  params: CreateDeepAgentParams<
    TResponse,
    ContextSchema,
    TMiddleware,
    TSubagents,
    TTools,
    TStateSchema,
    TSkills
  > = {} as CreateDeepAgentParams<
    TResponse,
    ContextSchema,
    TMiddleware,
    TSubagents,
    TTools,
    TStateSchema,
    TSkills
  >,
) {
  const {
    model = "anthropic:claude-sonnet-4-6",
    tools = [],
    systemPrompt,
    stateSchema,
    middleware: customMiddleware = [],
    subagents = [],
    responseFormat,
    contextSchema,
    checkpointer,
    store,
    backend = (config) => new StateBackend(config),
    interruptOn,
    name,
    memory,
    skills,
    permissions = [],
  } = params;

  const collidingTools = tools
    .map((t) => t.name)
    .filter((n) => typeof n === "string" && BUILTIN_TOOL_NAMES.has(n));

  if (collidingTools.length > 0) {
    throw new ConfigurationError(
      `Tool name(s) [${collidingTools.join(", ")}] conflict with built-in tools. ` +
        `Rename your custom tools to avoid this.`,
      "TOOL_NAME_COLLISION",
    );
  }

  const harnessProfile =
    typeof model === "string"
      ? resolveHarnessProfile({ spec: model })
      : resolveHarnessProfile({
          providerHint: getModelProvider(model),
          identifierHint: getModelIdentifier(model),
        });

  const computeProfileFilesystemTools = (
    profile: HarnessProfile,
  ): readonly FsToolName[] | undefined => {
    const filesystemTools = FILESYSTEM_TOOL_NAMES.filter(
      (toolName) => !profile.excludedTools.has(toolName),
    );
    return filesystemTools.length === FILESYSTEM_TOOL_NAMES.length
      ? undefined
      : filesystemTools.includes("read_file")
        ? filesystemTools
        : ["read_file", ...filesystemTools];
  };
  const profileFilesystemTools = computeProfileFilesystemTools(harnessProfile);

  const resolveSubagentProfile = (
    subagentModel: SubAgent["model"],
  ): HarnessProfile => {
    if (subagentModel == null || subagentModel === model) return harnessProfile;
    return typeof subagentModel === "string"
      ? resolveHarnessProfile({ spec: subagentModel })
      : resolveHarnessProfile({
          providerHint: getModelProvider(subagentModel),
          identifierHint: getModelIdentifier(subagentModel),
        });
  };

  const toolOverrides = harnessProfile.toolDescriptionOverrides;
  const effectiveTools: StructuredTool[] =
    Object.keys(toolOverrides).length > 0
      ? (tools as StructuredTool[]).map((t) =>
          t.name in toolOverrides
            ? Object.assign(Object.create(Object.getPrototypeOf(t)), t, {
                description: toolOverrides[t.name],
              })
            : t,
        )
      : (tools as StructuredTool[]);

  const anthropicModel = isAnthropicModel(model);
  const bedrockModel = isBedrockConverseModel(model);
  let cacheMiddleware: AgentMiddleware[] = [];

  if (anthropicModel) {
    cacheMiddleware = [
      ...cacheMiddleware,
      anthropicPromptCachingMiddleware({
        unsupportedModelBehavior: "ignore",
        minMessagesToCache: 1,
      }),
      createCacheBreakpointMiddleware(),
    ];
  }

  if (bedrockModel) {
    cacheMiddleware = [
      ...cacheMiddleware,
      bedrockPromptCachingMiddleware({ unsupportedModelBehavior: "ignore" }),
    ];
  }

  let memoryMiddleware: AgentMiddleware[] = [];
  if (memory && memory.length > 0) {
    memoryMiddleware = [
      createMemoryMiddleware({
        backend,
        sources: memory,
        addCacheControl: anthropicModel,
      }),
    ];
  }

  // Hoisted above subagent construction so fork-mode specs can reuse this string.
  const promptConfig = normalizeSystemPrompt(systemPrompt);
  const activeBasePrompt =
    promptConfig.base !== undefined
      ? promptConfig.base
      : harnessProfile.baseSystemPrompt;
  const finalSystemPrompt = assemblePromptParts([
    promptConfig.prefix,
    activeBasePrompt,
    promptConfig.suffix,
    harnessProfile.systemPromptSuffix,
  ]);

  /**
   * Build the default head of a declarative subagent's middleware stack.
   * Skills go in the tail instead (see buildSubagentMiddleware).
   */
  const createSubagentDefaultMiddleware = (
    input: SubAgent,
    subagentProfile: HarnessProfile,
  ): AgentMiddleware[] => {
    const effectivePermissions = input.permissions ?? permissions;

    // Uses createSummarizationMiddleware (deepagents version) with backend support
    // and auto-computed defaults from model profile.
    return [
      // Enables filesystem operations and optional long-term memory storage.
      createFilesystemMiddleware({
        backend,
        permissions: effectivePermissions,
        tools: computeProfileFilesystemTools(subagentProfile),
      }),
      // Automatically summarizes conversation history when token limits are approached.
      // Uses createSummarizationMiddleware (deepagents version) with backend support
      // and auto-computed defaults from model profile.
      createSummarizationMiddleware({ backend }),
      // Patches tool calls to ensure compatibility across different model providers.
      createPatchToolCallsMiddleware(),
    ];
  };

  /**
   * The skills middleware for a stack: the last `SkillsMiddleware` among its
   * custom middleware, else one built from `sources`, else none. A custom one
   * is picked here rather than left to replace the default by name, because
   * without `sources` there is no default to replace and it would run with
   * the novel middleware instead.
   *
   * Either way it pins skills under the stack's permission `rules`: a custom
   * one without rules of its own is given them, and one with different rules
   * is a configuration error.
   */
  const resolveSkillsMiddleware = (
    sources: readonly string[] | undefined,
    custom: readonly AgentMiddleware[],
    rules: readonly FilesystemPermission[],
  ): AgentMiddleware[] => {
    const passed = custom.findLast(
      (entry) => entry.name === "SkillsMiddleware",
    );
    if (passed !== undefined) return [withSkillsPermissions(passed, rules)];
    return sources != null && sources.length > 0
      ? [createSkillsMiddleware({ backend, sources, permissions: rules })]
      : [];
  };

  const buildSubagentMiddleware = (
    input: SubAgent,
    generalPurpose = false,
  ): AgentMiddleware[] => {
    const subagentProfile = resolveSubagentProfile(input.model);
    const forked = isForkedSubAgent(input);
    const subagentDefaultMiddleware = createSubagentDefaultMiddleware(
      input,
      subagentProfile,
    );
    const inputMiddleware =
      forked && customMiddleware.length > 0
        ? mergeMiddleware(customMiddleware, input.middleware ?? [])
        : (input.middleware ?? []);
    // The general-purpose subagent and forks take the main agent's skills. A
    // fork may bring its own skills middleware instead, but its own `skills`
    // are rejected by the subagent middleware.
    const subagentPermissions = input.permissions ?? permissions;
    const subagentSkillsMiddleware = generalPurpose
      ? resolveSkillsMiddleware(skills, customMiddleware, subagentPermissions)
      : resolveSkillsMiddleware(
          forked ? skills : input.skills,
          inputMiddleware,
          subagentPermissions,
        );

    let subagentMiddleware = mergeMiddlewareStack(
      subagentDefaultMiddleware,
      inputMiddleware.map((entry) =>
        withSkillsPermissions(entry, subagentPermissions),
      ),
      [
        // Resolve profile middleware per stack so factories create fresh instances.
        ...resolveMiddleware(subagentProfile.extraMiddleware),
        // Innermost before caching, after the spec's own middleware, so skill
        // tool disclosure sees the compacted conversation and the model
        // actually called.
        ...subagentSkillsMiddleware,
        ...cacheMiddleware,
        ...(forked && memory != null && memory.length > 0
          ? [
              createMemoryMiddleware({
                backend,
                sources: memory,
                addCacheControl: anthropicModel,
              }),
            ]
          : []),
        // Last, so a spec's `modelFallbackMiddleware` catches refusals first.
        modelRefusalMiddleware(),
      ],
    );

    if (subagentProfile.excludedMiddleware.size > 0) {
      subagentMiddleware = subagentMiddleware.filter(
        (middleware) =>
          !subagentProfile.excludedMiddleware.has(middleware.name),
      );
    }

    if (subagentProfile.excludedTools.size > 0) {
      subagentMiddleware.push(
        createToolExclusionMiddleware(subagentProfile.excludedTools),
      );
    }

    if (
      !subagentProfile.excludedMiddleware.has("UnsupportedContentMiddleware") &&
      !subagentMiddleware.some(
        (middleware) => middleware.name === "UnsupportedContentMiddleware",
      )
    ) {
      subagentMiddleware.push(createUnsupportedContentMiddleware());
    }

    return subagentMiddleware;
  };

  const normalizeSubagentSpec = (
    input: SubAgent,
    generalPurpose = false,
  ): SubAgent => ({
    ...input,
    // Omitting tools here lets getSubagents() fall back to the parent's.
    middleware: buildSubagentMiddleware(input, generalPurpose),
  });

  const allSubagents = subagents as readonly AnySubAgent[];

  // Split the unified subagents array into sync and async subagents.
  // AsyncSubAgents are identified by the presence of a `graphId` field.
  const asyncSubAgents = allSubagents.filter((item): item is AsyncSubAgent =>
    isAsyncSubAgent(item),
  );

  // Process sync subagents:
  // - CompiledSubAgent: use as-is (already has its own middleware baked in)
  // - SubAgent: apply the default deep-agent subagent middleware stack
  //   (a `mode: "fork"` spec gets the same treatment, plus mirrored middleware)
  const inlineSubagents = allSubagents
    .filter(
      (item): item is SubAgent | CompiledSubAgent => !isAsyncSubAgent(item),
    )
    .map((item) => ("runnable" in item ? item : normalizeSubagentSpec(item)));

  const gpConfig = harnessProfile.generalPurposeSubagent;
  const gpDisabled = gpConfig?.enabled === false;

  if (
    !gpDisabled &&
    !inlineSubagents.some(
      (item) => item.name === GENERAL_PURPOSE_SUBAGENT["name"],
    )
  ) {
    const gpSystemPrompt =
      gpConfig?.systemPrompt ??
      applyProfilePrompt(harnessProfile, GENERAL_PURPOSE_SUBAGENT.systemPrompt);

    const generalPurposeSpec = normalizeSubagentSpec(
      {
        ...GENERAL_PURPOSE_SUBAGENT,
        description:
          gpConfig?.description ?? GENERAL_PURPOSE_SUBAGENT.description,
        systemPrompt: gpSystemPrompt,
        model,
        tools: effectiveTools,
      },
      true,
    );
    generalPurposeSpec.middleware = mergeMiddlewareStack(
      generalPurposeSpec.middleware ?? [],
      customMiddleware.map((entry) =>
        withSkillsPermissions(entry, permissions),
      ),
      [],
      { appendNew: false },
    );
    inlineSubagents.unshift(generalPurposeSpec);
  }

  const skillsMiddleware = resolveSkillsMiddleware(
    skills,
    customMiddleware,
    permissions,
  );

  // Built-in middleware array - core middleware with known types.
  // This tuple is typed without conditional spreads to preserve tuple inference.
  // Optional middleware (skills, memory, HITL, async) are appended at runtime.
  const builtInMiddleware = [
    // Enables filesystem operations and optional long-term memory storage.
    createFilesystemMiddleware({
      backend,
      permissions,
      tools: profileFilesystemTools,
    }),
    // Enables delegation to specialized subagents for complex tasks.
    createSubAgentMiddleware({
      defaultModel: model,
      defaultTools: effectiveTools,
      defaultInterruptOn: interruptOn,
      subagents: inlineSubagents,
      generalPurposeAgent: false,
      taskDescription: toolOverrides.task ?? null,
      parentSystemPrompt: finalSystemPrompt,
    }),
    // Automatically summarizes conversation history when token limits are approached.
    // Uses createSummarizationMiddleware (deepagents version) with backend support
    // for conversation history offloading and auto-computed defaults from model profile.
    createSummarizationMiddleware({ backend }),
    // Patches tool calls to ensure compatibility across different model providers.
    createPatchToolCallsMiddleware(),
  ] as const;

  const [
    fsMiddleware,
    subagentMiddleware,
    summarizationMiddleware,
    patchToolCallsMiddleware,
  ] = builtInMiddleware;

  // Runtime middleware array: combine core middleware, custom overrides, and tail middleware.
  const coreMiddleware: AgentMiddleware[] = [
    // Wakes the agent that launched this one as an async subagent, when its run ends.
    createParentNotifierMiddleware(),
    fsMiddleware,
    subagentMiddleware,
    summarizationMiddleware,
    patchToolCallsMiddleware,
    // Optional async subagent bridge.
    ...(asyncSubAgents.length > 0
      ? [createAsyncSubAgentMiddleware({ asyncSubAgents })]
      : []),
  ];
  const tailMiddleware: AgentMiddleware[] = [
    // Profile middleware runs before cache middleware so it participates in prompt caching.
    ...resolveMiddleware(harnessProfile.extraMiddleware),
    // Optional root-level skills. Innermost before caching, after novel user
    // middleware (spliced in ahead of the tail), so skill tool disclosure sees
    // the compacted conversation and the model actually called, after any
    // fallback or routing middleware.
    ...skillsMiddleware,
    // Optional Anthropic cache controls.
    ...cacheMiddleware,
    // Optional memory support.
    ...memoryMiddleware,
    // Optional human-in-the-loop tool interrupts.
    ...(interruptOn ? [humanInTheLoopMiddleware({ interruptOn })] : []),
    // In the tail, so a caller's `modelFallbackMiddleware` catches refusals first.
    modelRefusalMiddleware(),
  ];

  // A custom skills middleware replaces the tail's by name, so it gets the
  // agent's permission rules here too.
  let middleware: AgentMiddleware[] = mergeMiddlewareStack(
    coreMiddleware,
    customMiddleware.map((entry) => withSkillsPermissions(entry, permissions)),
    tailMiddleware,
  );

  // Apply profile middleware exclusions after custom replacement so exclusions win.
  if (harnessProfile.excludedMiddleware.size > 0) {
    const excluded = harnessProfile.excludedMiddleware;
    middleware = middleware.filter((entry) => !excluded.has(entry.name));
  }

  // Apply profile tool exclusions via a filtering middleware that runs
  // after all tool-injecting middleware.
  if (harnessProfile.excludedTools.size > 0) {
    middleware.push(
      createToolExclusionMiddleware(harnessProfile.excludedTools),
    );
  }

  if (
    !harnessProfile.excludedMiddleware.has("UnsupportedContentMiddleware") &&
    !middleware.some((m) => m.name === "UnsupportedContentMiddleware")
  ) {
    middleware.push(createUnsupportedContentMiddleware());
  }

  const agent = createAgent({
    model,
    ...(finalSystemPrompt !== "" && { systemPrompt: finalSystemPrompt }),
    stateSchema: deepAgentStateSchema(stateSchema),
    tools: effectiveTools,
    middleware,
    ...(responseFormat !== null && { responseFormat }),
    contextSchema,
    checkpointer,
    store,
    name,
  }).withConfig({
    recursionLimit: 10_000,
    metadata: {
      ls_integration: "deepagents",
      lc_agent_name: name,
    },
  });

  // LangChain's internal `jumpTo` control channel is cleared by structured
  // response retries and user afterModel middleware. Multiple clears in the
  // same graph step are equivalent, so allow one of them instead of throwing
  // an INVALID_CONCURRENT_GRAPH_UPDATE for `[null, null]`.
  const jumpToChannel = agent.graph?.channels?.jumpTo as
    | { guard?: boolean }
    | undefined;
  if (jumpToChannel) {
    jumpToChannel.guard = false;
  }

  /**
   * Combine custom middleware with flattened subagent middleware for complete type inference
   * This ensures InferMiddlewareStates captures state from both sources
   */
  type AllMiddleware = readonly [
    // Middleware mounted only when its option is present (see the runtime
    // `skillsMiddleware` spread above) — keeps state in sync with the options.
    ...InferOptionalMiddleware<TSkills>,
    ...typeof builtInMiddleware,
    ...TMiddleware,
    ...FlattenSubAgentMiddleware<TSubagents>,
  ];

  /**
   * Return as DeepAgent with proper DeepAgentTypeConfig
   * - Response: InferStructuredResponse<TResponse> (unwraps ToolStrategy<T>/ProviderStrategy<T> → T)
   * - State: User-provided stateSchema, merged with middleware-derived state downstream
   * - Context: ContextSchema
   * - Middleware: AllMiddleware (built-in + custom + subagent middleware for state inference)
   * - Tools: TTools
   * - Subagents: TSubagents (for type-safe streaming)
   */
  return agent as unknown as DeepAgent<
    DeepAgentTypeConfig<
      InferStructuredResponse<TResponse>,
      TStateSchema,
      ContextSchema,
      AllMiddleware,
      TTools,
      TSubagents
    >
  >;
}
