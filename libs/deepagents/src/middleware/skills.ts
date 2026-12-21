/**
 * Backend-agnostic skills middleware for loading agent skills from any backend.
 *
 * This middleware implements Anthropic's agent skills pattern with progressive disclosure,
 * loading skills from backend storage via configurable sources.
 *
 * ## Architecture
 *
 * Skills are loaded from one or more **sources** - paths in a backend where skills are
 * organized. Sources are loaded in order, with later sources overriding earlier ones
 * when skills have the same name (last one wins). This enables layering: base -> user
 * -> project -> team skills.
 *
 * The middleware uses backend APIs exclusively (no direct filesystem access), making it
 * portable across different storage backends (filesystem, state, remote storage, etc.).
 *
 * ## Usage
 *
 * ```typescript
 * import { createSkillsMiddleware, FilesystemBackend } from "@anthropic/deepagents";
 *
 * const middleware = createSkillsMiddleware({
 *   backend: new FilesystemBackend({ rootDir: "/" }),
 *   sources: [
 *     "/skills/user/",      // parent dir: every subdir with SKILL.md is loaded
 *     "/skills/project/",   // parent dir: every subdir with SKILL.md is loaded
 *     "/skills/my-skill/",  // direct path: SKILL.md lives at the root of this dir
 *   ],
 * });
 *
 * const agent = createDeepAgent({ middleware: [middleware] });
 * ```
 *
 * Or use the `skills` parameter on createDeepAgent:
 *
 * ```typescript
 * const agent = createDeepAgent({
 *   skills: ["/skills/user/", "/skills/project/", "/skills/my-skill/"],
 * });
 * ```
 */

import { z } from "zod";
import yaml from "yaml";
import {
  context,
  createMiddleware,
  type ModelRequest,
  type Runtime,
  /**
   * required for type inference
   */
  type AgentMiddleware as _AgentMiddleware,
} from "langchain";
import { omitPayload } from "@langchain/core/tracers/tracer_langchain";
import type { ConfigurableModel } from "langchain/chat_models/universal";
import {
  Command,
  Overwrite,
  ReducedValue,
  StateSchema,
} from "@langchain/langgraph";
import {
  addNotificationMetadata,
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { Runnable, RunnableBinding } from "@langchain/core/runnables";
import {
  isLangChainTool,
  type ClientTool,
  type ServerTool,
  type StructuredToolParams,
} from "@langchain/core/tools";
import { isOpenAITool } from "@langchain/core/language_models/base";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { convertToOpenAIFunction } from "@langchain/core/utils/function_calling";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { isInteropZodSchema } from "@langchain/core/utils/types";

import type {
  AnyBackendProtocol,
  BackendFactory,
  BackendProtocolV2,
} from "../backends/protocol.js";
import { isSandboxBackend, resolveBackend } from "../backends/protocol.js";
import type { StateBackend } from "../backends/state.js";
import type { BaseStore } from "@langchain/langgraph-checkpoint";
import { filesValue } from "../values.js";
import { adaptBackendProtocol } from "../backends/utils.js";
import { ConfigurationError } from "../errors.js";
import type { FilesystemPermission } from "../permissions/types.js";
import { validatePermissionPaths } from "../permissions/enforce.js";
import { checkPermission } from "./fs.js";
import { getModelProvider } from "../utils.js";
// Security: Maximum size for SKILL.md files to prevent DoS attacks (10MB)
export const MAX_SKILL_FILE_SIZE = 10 * 1024 * 1024;

export const DEFAULT_SKILL_READ_LINE_LIMIT = 1000;

// Agent Skills specification constraints (https://agentskills.io/specification)
export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
export const MAX_SKILL_COMPATIBILITY_LENGTH = 500;

/**
 * File extensions a skill module entrypoint may use.
 */
export const SKILL_MODULE_EXTENSIONS = [
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".jsx",
  ".tsx",
];

/** `SKILL.md` frontmatter `metadata` key listing the skill's include names, space-separated. */
const INCLUDE_TOOLS_KEY = "include_tools";

/** YAML frontmatter between `---` delimiters at the start of a `SKILL.md`. */
const FRONTMATTER_PATTERN = /^---\s*\n([\s\S]*?)\n---\s*\n/;

/**
 * Metadata for a skill per Agent Skills specification.
 */
export interface SkillMetadata {
  /**
   * Skill identifier.
   *
   * Constraints per Agent Skills specification:
   *
   * - 1-64 characters
   * - Unicode lowercase alphanumeric and hyphens only (`a-z` and `-`).
   * - Must not start or end with `-`
   * - Must not contain consecutive `--`
   * - Must match the parent directory name containing the `SKILL.md` file
   */
  name: string;

  /**
   * What the skill does.
   *
   * Constraints per Agent Skills specification:
   *
   * - 1-1024 characters
   * - Should describe both what the skill does and when to use it
   * - Should include specific keywords that help agents identify relevant tasks
   */
  description: string;

  /** Path to the SKILL.md file in the backend */
  path: string;

  /** License name or reference to bundled license file. */
  license?: string | null;

  /**
   * Environment requirements.
   *
   * Constraints per Agent Skills specification:
   *
   * - 1-500 characters if provided
   * - Should only be included if there are specific compatibility requirements
   * - Can indicate intended product, required packages, etc.
   */
  compatibility?: string | null;

  /**
   * Arbitrary key-value mapping for additional metadata.
   *
   * Clients can use this to store additional properties not defined by the spec.
   *
   * It is recommended to keep key names unique to avoid conflicts.
   */
  metadata?: Record<string, string>;

  /**
   * Tool names the skill recommends using.
   *
   * Warning: this is experimental.
   *
   * Constraints per Agent Skills specification:
   *
   * - Space-delimited list of tool names
   */
  allowedTools?: string[];

  /**
   * Path to a JS/TS entrypoint file for a QuickJS REPL module, relative to the skill
   * directory.
   */
  module?: string;
}

/**
 * Return the skill tools that one `metadata.include_tools` name stands for.
 *
 * A resolver lets a skill list tools whose real names are only known at
 * runtime, such as generated MCP tool names, and lets one name stand for a
 * family of tools. It's called with the name and the agent's `runtime`, on
 * every model call while a read or pin of a skill listing that name stays in
 * context, and again before one of its tools runs. It may return the tools or
 * a promise of them.
 *
 * - Return the same tools for the same name within a thread, or the prompt
 *   cache breaks: a change moves bytes at a position that has already been
 *   sent.
 * - Keep it cheap, or cache, since it runs on every model call.
 * - One resolver serves every thread, so scope any cache by what the tools
 *   depend on, usually something in `runtime.context`.
 * - Names are resolved concurrently, so cache the pending promise, not only
 *   its result.
 * - Exceptions propagate out of the model call or tool call. To degrade
 *   gracefully, catch inside the resolver and return `[]`.
 *
 * A name that exactly matches a tool already in the request is claimed by that
 * tool and never passed to the resolver.
 *
 * @example
 * ```typescript
 * // e.g. every tool on a Linear MCP connection, whatever their generated names
 * const resolveSkillTools: SkillToolResolver<{ workspaceId: string }> = async (
 *   name,
 *   runtime,
 * ) => (await toolsForWorkspace(runtime.context.workspaceId))[name] ?? [];
 *
 * createSkillsMiddleware({ backend, sources: ["/skills/"], tools: resolveSkillTools });
 * ```
 */
export type SkillToolResolver<TContext = unknown> = (
  name: string,
  runtime: Runtime<TContext>,
) => readonly ClientTool[] | Promise<readonly ClientTool[]>;

/**
 * Options for the skills middleware.
 *
 * @typeParam TContext - The agent's context type, as a `tools` resolver
 *   receives it on `runtime.context`.
 */
export interface SkillsMiddlewareOptions<TContext = unknown> {
  /**
   * Backend instance or factory function for file operations.
   * Use a factory for StateBackend since it requires runtime state.
   */
  backend:
    | AnyBackendProtocol
    | BackendFactory
    | ((config: { state: unknown; store?: BaseStore }) => StateBackend);

  /**
   * List of skill source paths to load.
   * Paths must use POSIX conventions (forward slashes).
   * Later sources override earlier ones for skills with the same name (last one wins).
   *
   * Two formats are accepted for each entry:
   *
   * - **Parent directory** (e.g. `"/skills/"`, `"/skills/user/"`): the directory
   *   is scanned and every subdirectory that contains a `SKILL.md` is loaded as
   *   a separate skill.
   *
   * - **Direct skill path** (e.g. `"/skills/my-skill/"`): the path points to a
   *   single skill directory whose `SKILL.md` lives at its root. Detected
   *   automatically when the directory listing contains a `SKILL.md` file.
   *
   * Both formats can be mixed in the same array:
   * ```typescript
   * sources: [
   *   "/skills/",                         // loads all skills in the directory
   *   "/skills/my-skill/",                // loads a single skill by path
   * ]
   * ```
   */
  sources: readonly string[];

  /**
   * Tools the model sees only after a skill that lists them in its `SKILL.md`
   * frontmatter, as a space-separated `metadata.include_tools`, is read or
   * pinned.
   *
   * Pass an array of tools, or a {@link SkillToolResolver} that looks up the
   * tools one `include_tools` name stands for when a skill is read or pinned.
   * Unlike other middleware's tools, these are never registered with the
   * agent: see {@link createSkillsMiddleware} for how they are disclosed and
   * gated.
   */
  tools?: readonly ClientTool[] | SkillToolResolver<TContext>;

  /**
   * Filesystem permission rules to apply when pinning a skill.
   *
   * A skill named in `pinnedSkills` is pinned only if these rules let
   * `read_file` read its `SKILL.md`. Pass the same rules as the agent's
   * filesystem middleware; `createDeepAgent` does this for you, including
   * for a skills middleware passed in `middleware` without its own rules.
   * It can't for a copy of one made with object spread, so pass the rules
   * here when wrapping the middleware.
   */
  permissions?: readonly FilesystemPermission[];
}

/**
 * Key of the hook {@link createSkillsMiddleware} sets on its middleware, which
 * `createDeepAgent` uses to give a skills middleware passed in `middleware`
 * the agent's permission rules.
 *
 * @internal
 */
export const SKILLS_PERMISSIONS = Symbol.for("deepagents.skills.permissions");

/**
 * The hook under {@link SKILLS_PERMISSIONS}: the middleware's own rules, and
 * a way to build the same middleware with other rules.
 *
 * @internal
 */
export interface SkillsPermissionsHook {
  permissions: readonly FilesystemPermission[];
  withPermissions: (
    permissions: readonly FilesystemPermission[],
  ) => _AgentMiddleware;
}

/**
 * Zod schema for a single skill metadata entry.
 */
export const SkillMetadataEntrySchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  license: z.string().nullable().optional(),
  compatibility: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  allowedTools: z.array(z.string()).optional(),
  module: z.string().optional(),
});

/**
 * Type for a single skill metadata entry.
 */
export type SkillMetadataEntry = z.infer<typeof SkillMetadataEntrySchema>;

/**
 * State value for a middleware's `skillsMetadata` field.
 *
 * A middleware can only read and write the fields declared on its own state
 * schema. A middleware that needs `skillsMetadata` — to inspect the skills
 * loaded for the thread, or to set the field to `null` and make the next model
 * call reload every source — declares it with this value.
 *
 * Treat the value as opaque: it is meant to be passed to `StateSchema`, and
 * its concrete type is an implementation detail that may change. To type an
 * individual entry, use {@link SkillMetadataEntry}.
 *
 * @example
 * ```typescript
 * import { createMiddleware } from "langchain";
 * import { StateSchema } from "@langchain/langgraph";
 * import { skillsMetadataValue } from "deepagents";
 *
 * const reloadEditedSkills = createMiddleware({
 *   name: "ReloadEditedSkills",
 *   stateSchema: new StateSchema({ skillsMetadata: skillsMetadataValue }),
 *   afterAgent: (state) =>
 *     agentEditedSkills(state) ? { skillsMetadata: null } : undefined,
 * });
 * ```
 */
export const skillsMetadataValue = z.array(SkillMetadataEntrySchema).nullish();

/**
 * State value for a middleware's `pinnedSkills` field: the names of skills to
 * pin.
 *
 * The next time the skills middleware's `beforeModel` runs, before a model
 * call, each named skill's `SKILL.md`, without its frontmatter, is appended to
 * the conversation as its own `HumanMessage`, in the order named. The message
 * is a snapshot: editing the file later doesn't change it, and naming the
 * skill again appends a new copy.
 *
 * Names only, matched exactly against the loaded skills. A name that isn't
 * loaded, or whose `SKILL.md` can't be read, is skipped without an error. The
 * key is cleared once consumed, so a later run pins nothing unless it names
 * skills again. Writes in the same step add up, so parallel tool calls can
 * each pin skills by returning a `Command`.
 *
 * Like {@link skillsMetadataValue}, treat the value as opaque. A middleware
 * declares it on its state schema to set `pinnedSkills` from its own hooks.
 *
 * @example
 * ```typescript
 * import { createMiddleware } from "langchain";
 * import { StateSchema } from "@langchain/langgraph";
 * import { pinnedSkillsValue } from "deepagents";
 *
 * const routeSkills = createMiddleware({
 *   name: "RouteSkills",
 *   stateSchema: new StateSchema({ pinnedSkills: pinnedSkillsValue }),
 *   beforeAgent: (state) => ({ pinnedSkills: skillsFor(state.messages) }),
 * });
 * ```
 */
export const pinnedSkillsValue = new ReducedValue(
  z.array(z.string()).default(() => []),
  {
    reducer: (stored, written) => [...(stored ?? []), ...(written ?? [])],
  },
);

/**
 * State schema for skills middleware.
 */
const SkillsStateSchema = new StateSchema({
  skillsMetadata: skillsMetadataValue,
  pinnedSkills: pinnedSkillsValue,
  files: filesValue,
  /**
   * The skill tools disclosed to the latest model call, each mapped to the
   * include name that produced it, for the tool-time gate. Written on every
   * model call of a skills middleware with skill tools. The last write wins,
   * so a model call retried within one step can write it again.
   */
  _skillToolsDisclosed: new ReducedValue(
    z.record(z.string(), z.string()).optional(),
    { reducer: (_previous, next) => next },
  ),
});

/**
 * Skills System Documentation prompt template.
 */
const SKILLS_SYSTEM_PROMPT = context`
  ## Skills System

  You have access to a skills library that provides specialized capabilities and domain knowledge.

  {skills_locations}

  **Available Skills:**

  {skills_list}

  **How to Use Skills (Progressive Disclosure):**

  Skills follow a **progressive disclosure** pattern - you know they exist (name + description above), but you only read the full instructions when needed:

  1. **Recognize when a skill applies**: Check if the user's task matches any skill's description
  2. **Read the skill's full instructions**: Use \`read_file\` on the path shown in the skill list above.
     Read the entire file, continuing with \`offset\`/\`limit\` if the result is truncated.
  3. **Follow the skill's instructions**: SKILL.md contains step-by-step workflows, best practices, and examples
  4. **Access supporting files**: Resolve relative paths in a skill's instructions against the directory containing its SKILL.md, then use the resolved paths to read helper scripts, configs, or reference docs

  **When to Use Skills:**
  - When the user's request matches a skill's domain (e.g., "research X" → web-research skill)
  - When you need specialized knowledge or structured workflows
  - When a skill provides proven patterns for complex tasks
  **Skills are Self-Documenting:**
  - Each SKILL.md tells you exactly what the skill does and how to use it
  - The skill list above shows the full path for each skill's SKILL.md file

  **Skill Scripts:**
  Skills may contain scripts or other executable files. {skill_script_usage}

  **Example Workflow:**

  User: "Can you research the latest developments in quantum computing?"

  1. Check available skills above → See "web-research" skill with its full path
  2. Read the full skill file: \`read_file(file_path, limit=${DEFAULT_SKILL_READ_LINE_LIMIT})\`
  3. Follow the skill's research workflow (search → organize → synthesize)
  4. Resolve supporting file paths against the skill's directory before using them

  Remember: Skills are tools to make you more capable and consistent. When in doubt, check if a skill exists for the task!
`;

/**
 * Validate skill name per Agent Skills specification.
 *
 * Constraints per Agent Skills specification:
 *
 * - 1-64 characters
 * - Unicode lowercase alphanumeric and hyphens only (`a-z` and `-`).
 * - Must not start or end with `-`
 * - Must not contain consecutive `--`
 * - Must match the parent directory name containing the `SKILL.md` file
 *
 * Unicode lowercase alphanumeric means any lowercase or decimal digit, which
 * covers accented Latin characters (e.g., `'café'`, `'über-tool'`) and other
 * scripts.
 *
 * @param name - The skill name from YAML frontmatter
 * @param directoryName - The parent directory name
 * @returns `{ valid, error }` tuple. Error is empty string if valid.
 */
export function validateSkillName(
  name: string,
  directoryName: string,
): { valid: boolean; error: string } {
  if (!name) {
    return { valid: false, error: "name is required" };
  }
  if (name.length > MAX_SKILL_NAME_LENGTH) {
    return { valid: false, error: "name exceeds 64 characters" };
  }
  if (name.startsWith("-") || name.endsWith("-") || name.includes("--")) {
    return {
      valid: false,
      error: "name must be lowercase alphanumeric with single hyphens only",
    };
  }
  for (const c of name) {
    if (c === "-") continue;
    if (/\p{Ll}/u.test(c) || /\p{Nd}/u.test(c)) continue;
    return {
      valid: false,
      error: "name must be lowercase alphanumeric with single hyphens only",
    };
  }
  if (name !== directoryName) {
    return {
      valid: false,
      error: `name '${name}' must match directory name '${directoryName}'`,
    };
  }
  return { valid: true, error: "" };
}

/**
 * Validate and normalize the metadata field from YAML frontmatter.
 *
 * YAML parsing can return any type for the `metadata` key. This ensures the
 * value in {@link SkillMetadata} is always a `Record<string, string>` by
 * coercing via `String()` and rejecting non-object inputs. It also warns when
 * `include_tools` isn't a space-separated string of tool names.
 *
 * @param raw - Raw value from `frontmatterData.metadata`.
 * @param skillPath - Path to the `SKILL.md` file (for warning messages).
 * @returns A validated `Record<string, string>`.
 */
export function validateMetadata(
  raw: unknown,
  skillPath: string,
): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    if (raw) {
      console.warn(
        `Ignoring non-object metadata in ${skillPath} (got ${typeof raw})`,
      );
    }
    return {};
  }
  const includeTools = (raw as Record<string, unknown>)[INCLUDE_TOOLS_KEY];
  // A YAML list would be coerced to `"a,b"`, whose names never match a tool.
  if (
    Array.isArray(includeTools) ||
    (typeof includeTools === "string" && includeTools.includes(","))
  ) {
    console.warn(
      `metadata.include_tools in ${skillPath} should be a space-separated string of tool names; got ${JSON.stringify(includeTools)}`,
    );
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    result[String(k)] = String(v);
  }
  return result;
}

/**
 * Build a parenthetical annotation string from optional skill fields.
 *
 * Combines license and compatibility into a comma-separated string for
 * display in the system prompt skill listing.
 *
 * @param skill - Skill metadata to extract annotations from.
 * @returns Annotation string like `'License: MIT, Compatibility: Python 3.10+'`,
 *   or empty string if neither field is set.
 */
export function formatSkillAnnotations(skill: SkillMetadata): string {
  const parts: string[] = [];
  if (skill.license) {
    parts.push(`License: ${skill.license}`);
  }
  if (skill.compatibility) {
    parts.push(`Compatibility: ${skill.compatibility}`);
  }
  return parts.join(", ");
}

/**
 * Parse YAML frontmatter from `SKILL.md` content.
 *
 * Extracts metadata per Agent Skills specification from YAML frontmatter
 * delimited by `---` markers at the start of the content.
 *
 * @param content - Content of the `SKILL.md` file
 * @param skillPath - Path to the `SKILL.md` file (for error messages and metadata)
 * @param directoryName - Name of the parent directory containing the skill
 * @returns `SkillMetadata` if parsing succeeds, `null` if parsing fails or
 *   validation errors occur
 */
export function parseSkillMetadataFromContent(
  content: string,
  skillPath: string,
  directoryName: string,
): SkillMetadata | null {
  if (content.length > MAX_SKILL_FILE_SIZE) {
    console.warn(
      `Skipping ${skillPath}: content too large (${content.length} bytes)`,
    );
    return null;
  }

  const match = content.match(FRONTMATTER_PATTERN);

  if (!match) {
    console.warn(`Skipping ${skillPath}: no valid YAML frontmatter found`);
    return null;
  }

  const frontmatterStr = match[1];

  // Parse YAML
  let frontmatterData: Record<string, unknown>;
  try {
    frontmatterData = yaml.parse(frontmatterStr);
  } catch (e) {
    console.warn(`Invalid YAML in ${skillPath}:`, e);
    return null;
  }

  if (!frontmatterData || typeof frontmatterData !== "object") {
    console.warn(`Skipping ${skillPath}: frontmatter is not a mapping`);
    return null;
  }

  // Validate required fields - coerce and strip whitespace
  const name = String(frontmatterData.name ?? "").trim();
  const description = String(frontmatterData.description ?? "").trim();

  if (!name || !description) {
    console.warn(
      `Skipping ${skillPath}: missing required 'name' or 'description'`,
    );
    return null;
  }

  // Validate name format per spec (warn but continue for backwards compatibility)
  const validation = validateSkillName(name, directoryName);
  if (!validation.valid) {
    console.warn(
      `Skill '${name}' in ${skillPath} does not follow Agent Skills specification: ${validation.error}. Consider renaming for spec compliance.`,
    );
  }

  // Validate description length per spec (max 1024 chars)
  let descriptionStr = description;
  if (descriptionStr.length > MAX_SKILL_DESCRIPTION_LENGTH) {
    console.warn(
      `Description exceeds ${MAX_SKILL_DESCRIPTION_LENGTH} characters in ${skillPath}, truncating`,
    );
    descriptionStr = descriptionStr.slice(0, MAX_SKILL_DESCRIPTION_LENGTH);
  }

  // Parse allowed-tools: support both YAML list and space-delimited string
  const rawTools = frontmatterData["allowed-tools"];
  let allowedTools: string[];
  if (rawTools) {
    if (Array.isArray(rawTools)) {
      allowedTools = rawTools.map((t) => String(t).trim()).filter(Boolean);
    } else {
      // Split on whitespace (handles multiple consecutive spaces)
      allowedTools = String(rawTools).split(/\s+/).filter(Boolean);
    }
  } else {
    allowedTools = [];
  }

  // Validate and truncate compatibility length
  let compatibilityStr =
    String(frontmatterData.compatibility ?? "").trim() || null;
  if (
    compatibilityStr &&
    compatibilityStr.length > MAX_SKILL_COMPATIBILITY_LENGTH
  ) {
    console.warn(
      `Compatibility exceeds ${MAX_SKILL_COMPATIBILITY_LENGTH} characters in ${skillPath}, truncating`,
    );
    compatibilityStr = compatibilityStr.slice(
      0,
      MAX_SKILL_COMPATIBILITY_LENGTH,
    );
  }

  return {
    name,
    description: descriptionStr,
    path: skillPath,
    metadata: validateMetadata(frontmatterData.metadata ?? {}, skillPath),
    license: String(frontmatterData.license ?? "").trim() || null,
    compatibility: compatibilityStr,
    allowedTools,
    module: validateModulePath(frontmatterData.module),
  };
}

/**
 * Read a single file from the backend, returning its content as a string or
 * null if the file does not exist or cannot be read.
 */
async function readFileFromBackend(
  backend: BackendProtocolV2,
  filePath: string,
): Promise<string | null> {
  if (backend.downloadFiles) {
    const results = await backend.downloadFiles([filePath]);
    if (results.length !== 1) {
      return null;
    }
    const response = results[0];
    if (response.error != null || response.content == null) {
      return null;
    }
    return new TextDecoder().decode(response.content);
  }
  const readResult = await backend.read(filePath);
  if (readResult.error) {
    return null;
  }
  if (typeof readResult.content !== "string") {
    return null;
  }
  return readResult.content;
}

/**
 * List all skills from a backend source.
 *
 * Supports two source formats:
 *
 * - **Parent directory** (e.g. `"/skills/"`): the directory is scanned for
 *   subdirectories, each of which must contain a `SKILL.md` file. This is the
 *   standard pattern for hosting a collection of skills in one place.
 *
 * - **Direct skill path** (e.g. `"/skills/my-skill/"`): the path points to a
 *   single skill directory that contains `SKILL.md` directly. Detected
 *   automatically when the directory listing includes a `SKILL.md` file entry.
 */
async function listSkillsFromBackend(
  backend: AnyBackendProtocol,
  sourcePath: string,
): Promise<SkillMetadata[]> {
  const adaptedBackend = adaptBackendProtocol(backend);
  const skills: SkillMetadata[] = [];

  // Detect path separator (Windows uses \, Unix uses /)
  const pathSep = sourcePath.includes("\\") ? "\\" : "/";

  // Normalize path to ensure it ends with the appropriate separator
  const normalizedPath =
    sourcePath.endsWith("/") || sourcePath.endsWith("\\")
      ? sourcePath
      : `${sourcePath}${pathSep}`;

  // List entries in the source directory (files and subdirectories) via ls
  let fileInfos: { path: string; is_dir?: boolean }[];
  try {
    const lsResult = await adaptedBackend.ls(normalizedPath);
    if (lsResult.error || !lsResult.files) {
      // Source path doesn't exist or can't be listed
      return [];
    }
    fileInfos = lsResult.files;
  } catch {
    // Source path doesn't exist or can't be listed
    return [];
  }

  // Convert FileInfo[] to entries format
  // Handle both forward slashes (Unix) and backslashes (Windows) in paths
  const entries = fileInfos.map((info) => ({
    name:
      info.path
        .replace(/[/\\]$/, "") // Remove trailing slash or backslash
        .split(/[/\\]/) // Split on either separator
        .pop() || "",
    type: (info.is_dir ? "directory" : "file") as "file" | "directory",
  }));

  // Direct skill path: SKILL.md lives immediately inside the source directory.
  // The source path itself is the skill — no subdirectory scan needed.
  if (entries.some((e) => e.type === "file" && e.name === "SKILL.md")) {
    const directoryName =
      normalizedPath
        .replace(/[/\\]$/, "")
        .split(/[/\\]/)
        .pop() || "";
    const skillMdPath = `${normalizedPath}SKILL.md`;
    const content = await readFileFromBackend(adaptedBackend, skillMdPath);
    if (content !== null) {
      const metadata = parseSkillMetadataFromContent(
        content,
        skillMdPath,
        directoryName,
      );
      if (metadata) {
        skills.push(metadata);
      }
    }
    return skills;
  }

  // Parent directory: scan subdirectories, each expected to contain SKILL.md.
  for (const entry of entries) {
    if (entry.type !== "directory") {
      continue;
    }

    const skillMdPath = `${normalizedPath}${entry.name}${pathSep}SKILL.md`;
    const content = await readFileFromBackend(adaptedBackend, skillMdPath);
    if (content === null) {
      continue;
    }

    const metadata = parseSkillMetadataFromContent(
      content,
      skillMdPath,
      entry.name,
    );

    if (metadata) {
      skills.push(metadata);
    }
  }

  return skills;
}

/**
 * Load the skills in every source, in order. A later source's skill replaces
 * an earlier one of the same name.
 */
async function loadSkills(
  backend: AnyBackendProtocol,
  sources: readonly string[],
): Promise<SkillMetadata[]> {
  const allSkills: Map<string, SkillMetadata> = new Map();

  // Load skills from each source in order (later sources override earlier)
  for (const sourcePath of sources) {
    try {
      const skills = await listSkillsFromBackend(backend, sourcePath);
      for (const skill of skills) {
        allSkills.set(skill.name, skill);
      }
    } catch (error) {
      // Log but continue - individual source failures shouldn't break everything
      console.debug(
        `[BackendSkillsMiddleware] Failed to load skills from ${sourcePath}:`,
        error,
      );
    }
  }

  return Array.from(allSkills.values());
}

/**
 * Whether `path` is a `SKILL.md` directly in one of `sources`, or in a direct
 * subdirectory of one: the two places {@link listSkillsFromBackend} finds a
 * skill.
 *
 * `skillsMetadata` can come from a run's input or another middleware, so a
 * skill's `path` is checked before it is pinned; otherwise a pin could read
 * any file the backend serves, outside the skill sources and the filesystem
 * permission rules.
 */
function isSkillPathInSources(
  path: string,
  sources: readonly string[],
): boolean {
  return sources.some((source) => {
    const pathSep = source.includes("\\") ? "\\" : "/";
    const prefix =
      source.endsWith("/") || source.endsWith("\\")
        ? source
        : `${source}${pathSep}`;
    if (!path.startsWith(prefix)) return false;
    const rest = path.slice(prefix.length);
    if (rest === "SKILL.md") return true;
    const suffix = `${pathSep}SKILL.md`;
    if (!rest.endsWith(suffix)) return false;
    const directory = rest.slice(0, -suffix.length);
    // One path segment, and not one Windows could resolve to `.` or `..`
    // by trimming trailing dots and spaces.
    return !/[/\\]/.test(directory) && !/^[. ]*$/.test(directory);
  });
}

/**
 * Return the path to read `skill`'s `SKILL.md` at, or `null` if `rules`
 * don't let `read_file` read it, with the same check `read_file` makes.
 */
async function pinnableSkillPath(
  backend: BackendProtocolV2,
  rules: readonly FilesystemPermission[],
  skill: SkillMetadata,
): Promise<string | null> {
  if (rules.length === 0) return skill.path;
  const permission = await checkPermission(
    backend,
    [...rules],
    "read",
    skill.path,
  ).catch(() => ({ error: "unresolvable" }));
  // Consider logging a skipped pin once we have a proper logging solution
  return permission.error === undefined ? permission.path : null;
}

/**
 * Return a message pinning each skill `names` refers to, in first-seen order.
 *
 * Skips a name that isn't in `skills`, a skill whose `path` isn't a
 * `SKILL.md` in one of `sources`, a skill whose `SKILL.md` the permission
 * `rules` don't let `read_file` read, and a skill whose `SKILL.md` is
 * missing, unreadable, empty, or larger than {@link MAX_SKILL_FILE_SIZE}.
 */
async function buildPinnedSkillMessages(
  backend: AnyBackendProtocol,
  names: readonly string[],
  skills: readonly SkillMetadata[],
  sources: readonly string[],
  rules: readonly FilesystemPermission[],
): Promise<HumanMessage[]> {
  const adaptedBackend = adaptBackendProtocol(backend);
  const skillsByName = new Map(skills.map((skill) => [skill.name, skill]));
  // Consider logging a skipped pin once we have a proper logging solution
  const namedSkills = [...new Set(names)].flatMap((name) => {
    const skill = skillsByName.get(name);
    return skill === undefined || !isSkillPathInSources(skill.path, sources)
      ? []
      : [skill];
  });
  const readPaths = await Promise.all(
    namedSkills.map((skill) => pinnableSkillPath(adaptedBackend, rules, skill)),
  );
  const skillsToPin = namedSkills.flatMap((skill, i) => {
    const readPath = readPaths[i];
    return readPath === null ? [] : [{ ...skill, readPath }];
  });
  // A backend that throws rather than returning an error is skipped too, so a
  // failed read never fails the run and leaves the pin pending.
  const contents = await Promise.all(
    skillsToPin.map((skill) =>
      readFileFromBackend(adaptedBackend, skill.readPath).catch(() => null),
    ),
  );
  return skillsToPin.flatMap((skill, i) => {
    const content = contents[i];
    // Consider logging a skipped pin once we have a proper logging solution
    if (!content || content.length > MAX_SKILL_FILE_SIZE) return [];
    return [buildPinnedSkillMessage(skill, content)];
  });
}

/** Return the message pinning `skill`, carrying its `SKILL.md` `content` without frontmatter. */
function buildPinnedSkillMessage(
  skill: SkillMetadata,
  content: string,
): HumanMessage {
  const body = content.replace(FRONTMATTER_PATTERN, "").trimEnd();
  const name = escapeXmlAttribute(skill.name);
  const path = escapeXmlAttribute(skill.path);
  const message = new HumanMessage({
    content: `<skill name="${name}" path="${path}">\n${body}\n</skill>`,
    additional_kwargs: {
      skill: {
        name: skill.name,
        path: skill.path,
        description: skill.description,
      },
    },
  });
  return addNotificationMetadata(message, { source: "pinned_skill" });
}

/** Escape `value` for a double-quoted XML attribute. */
function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Format skills locations for display in system prompt.
 * Shows priority indicator for the last source (highest priority).
 */
function formatSkillsLocations(sources: readonly string[]): string {
  if (sources.length === 0) {
    return "**Skills Sources:** None configured";
  }

  const lines: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    const sourcePath = sources[i];
    // Extract a friendly name from the path (last non-empty component)
    // Handle both Unix (/) and Windows (\) path separators
    const name =
      sourcePath
        .replace(/[/\\]$/, "")
        .split(/[/\\]/)
        .filter(Boolean)
        .pop()
        ?.replace(/^./, (c) => c.toUpperCase()) || "Skills";
    const suffix = i === sources.length - 1 ? " (higher priority)" : "";
    lines.push(`**${name} Skills**: \`${sourcePath}\`${suffix}`);
  }
  return lines.join("\n");
}

/**
 * Format skills metadata for display in system prompt.
 * Shows allowed tools for each skill if specified.
 */
export function formatSkillsList(
  skills: SkillMetadata[],
  sources: readonly string[],
): string {
  if (skills.length === 0) {
    const paths = sources.map((s) => `\`${s}\``).join(" or ");
    return `(No skills available yet. You can create skills in ${paths})`;
  }

  const lines: string[] = [];
  for (const skill of skills) {
    const annotations = formatSkillAnnotations(skill);
    let descLine = `- **${skill.name}**: ${skill.description}`;
    if (annotations) {
      descLine += ` (${annotations})`;
    }
    lines.push(descLine);
    if (skill.allowedTools && skill.allowedTools.length > 0) {
      lines.push(`  → Allowed tools: ${skill.allowedTools.join(", ")}`);
    }
    lines.push(`  → Read \`${skill.path}\` for full instructions`);
    if (skill.module !== undefined) {
      lines.push(`  → Import: \`await import("@/skills/${skill.name}")\``);
    }
  }

  return lines.join("\n");
}

/**
 * Returns true when `value` ends with a recognized skill module extension.
 */
function endsWithModuleExtension(value: string): boolean {
  for (const ext of SKILL_MODULE_EXTENSIONS) {
    if (value.endsWith(ext)) {
      return true;
    }
  }
  return false;
}

/**
 * Validate and normalize the `module` frontmatter key from a `SKILL.md`.
 *
 * Returns the normalized path (e.g. `"index.ts"`, `"lib/entry.js"`) or
 * `undefined` when the key is absent, empty, non-string, absolute, contains
 * path traversal, or uses an unsupported extension. Invalid values silently
 * degrade the skill to prose-only.
 */
export function validateModulePath(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) {
    return;
  }

  if (typeof raw !== "string") {
    return;
  }

  const stripped = raw.trim();
  if (stripped === "") {
    return;
  }

  // Normalize "./x" → "x" so the value lines up with the keys the loader
  // uses inside the installed module scope. Leaves "lib/util.js" untouched.
  const normalized = stripped.startsWith("./") ? stripped.slice(2) : stripped;

  if (normalized.startsWith("/")) {
    return;
  }

  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized.endsWith("/..")
  ) {
    return;
  }

  // Declaration files are type-only stubs with no runtime exports.
  if (
    normalized.endsWith(".d.ts") ||
    normalized.endsWith(".d.mts") ||
    normalized.endsWith(".d.cts")
  ) {
    return;
  }

  if (!endsWithModuleExtension(normalized)) {
    return;
  }

  return normalized;
}

/** Tool `extras` key (and provider field) that withholds a tool's schema until searched for. */
const DEFER_LOADING = "defer_loading";

/** Root `input_schema` keys the Anthropic API rejects, failing the whole request. */
const ANTHROPIC_ROOT_COMBINATORS = ["oneOf", "anyOf", "allOf"] as const;

/** `extras` keys `ChatAnthropic` copies into a tool's definition, bar the ones a disclosure must never carry. */
const ANTHROPIC_DEFINITION_EXTRAS = [
  "input_examples",
  "allowed_callers",
  "strict",
] as const;

/** A resolver whose output {@link callSkillToolResolver} has yet to check. */
type UncheckedResolver = (name: string, runtime: Runtime<unknown>) => unknown;

/**
 * Return the resolver the skills middleware's `tools` option stands for.
 *
 * A list is validated, then resolved by exact name.
 *
 * @throws {ConfigurationError} If `tools` is neither a list nor a function,
 *   or a list entry isn't a client tool or repeats a name.
 */
function toSkillToolResolver(tools: unknown): UncheckedResolver {
  if (tools != null && !Array.isArray(tools)) {
    if (typeof tools !== "function") {
      throw new ConfigurationError(
        `tools must be an array of tools or a resolver function, got ${typeof tools}; wrap a single tool in an array`,
        "SKILL_TOOLS_UNSUPPORTED_TYPE",
      );
    }
    return tools as UncheckedResolver;
  }
  const entries: unknown[] = tools ?? [];
  if (!entries.every(isClientTool)) {
    throw new ConfigurationError(
      "tools entries must be client tools; provider-native tool objects are not supported",
      "SKILL_TOOLS_UNSUPPORTED_TYPE",
    );
  }
  const names = entries.map((t) => t.name);
  const duplicates = [
    ...new Set(names.filter((n, i) => names.indexOf(n) !== i)),
  ].sort();
  if (duplicates.length > 0) {
    throw new ConfigurationError(
      `tools contains duplicate tool name(s): ${duplicates.join(", ")}`,
      "SKILL_TOOLS_DUPLICATE_NAME",
    );
  }
  const byName = new Map(entries.map((t) => [t.name, t]));
  return (name) => (byName.has(name) ? [byName.get(name)] : []);
}

/** Whether `value` is a runnable client tool rather than a provider-native or plain object. */
function isClientTool(value: unknown): value is ClientTool {
  return Runnable.isRunnable(value) && typeof value.name === "string";
}

/**
 * Call `resolver` for one include name, keeping the first of each tool name.
 *
 * @throws {TypeError} If the resolver returns something other than an array
 *   of client tools.
 */
async function callSkillToolResolver(
  resolver: UncheckedResolver,
  includeName: string,
  runtime: Runtime<unknown>,
): Promise<ClientTool[]> {
  const result = await resolver(includeName, runtime);
  if (!Array.isArray(result)) {
    throw new TypeError(
      `skill tool resolver must return an array of tools for '${includeName}', got ${typeof result}`,
    );
  }
  const tools = new Map<string, ClientTool>();
  for (const item of result) {
    if (!isClientTool(item)) {
      throw new TypeError(
        `skill tool resolver returned a non-tool ${typeof item} for '${includeName}'; expected tool instances`,
      );
    }
    if (!tools.has(item.name)) tools.set(item.name, item);
  }
  return [...tools.values()];
}

/** A successful `read_file` or a pin of a `SKILL.md` that lists tools. */
interface SkillRead {
  /** Index of the read's tool result or pinned skill message in the request's messages. */
  index: number;
  /** The entries of the skill's `metadata.include_tools`, in frontmatter order. */
  includeNames: string[];
}

/**
 * Return every successful `read_file` or pin of a `SKILL.md` that lists
 * tools, in message order.
 *
 * The read's or pin's path must equal the skill's path exactly, as the skills
 * listing shows it. Any `offset` or `limit` counts, and so does a result whose
 * content was later truncated or compacted, since only the call and the
 * result's status are read.
 */
function findSkillReads(
  messages: readonly BaseMessage[],
  skills: readonly {
    name: string;
    path: string;
    metadata?: Record<string, string>;
  }[],
): SkillRead[] {
  const skillsByPath = new Map<string, Omit<SkillRead, "index">>();
  for (const skill of skills) {
    const value = skill.metadata?.[INCLUDE_TOOLS_KEY];
    const includeNames =
      typeof value === "string" ? value.split(/\s+/).filter(Boolean) : [];
    if (includeNames.length > 0) {
      skillsByPath.set(skill.path, { includeNames });
    }
  }
  if (skillsByPath.size === 0) return [];
  const readPaths = new Map<string, unknown>();
  for (const message of messages) {
    if (!AIMessage.isInstance(message)) continue;
    for (const toolCall of message.tool_calls ?? []) {
      if (toolCall.name === "read_file" && toolCall.id) {
        readPaths.set(
          toolCall.id,
          toolCall.args?.file_path ?? toolCall.args?.path,
        );
      }
    }
  }
  const reads: SkillRead[] = [];
  messages.forEach((message, index) => {
    // A tool result's path is on the `read_file` call it answers; a pinned
    // skill message carries its own.
    let path: unknown;
    if (ToolMessage.isInstance(message) && message.status !== "error") {
      path = readPaths.get(message.tool_call_id);
    } else if (
      HumanMessage.isInstance(message) &&
      message.additional_kwargs?.lc_source === "pinned_skill"
    ) {
      path = (message.additional_kwargs.skill as { path?: unknown } | undefined)
        ?.path;
    } else {
      return;
    }
    const skill = typeof path === "string" ? skillsByPath.get(path) : undefined;
    if (skill !== undefined) reads.push({ index, ...skill });
  });
  return reads;
}

/** A tool as it appears in `request.tools`: a tool instance, or a plain or provider-native object. */
type RequestTool = ClientTool | ServerTool;

/** A request tool a disclosure can carry: a tool instance, or a plain LangChain definition such as tool search's stand-in. */
type DisclosableTool = RequestTool & StructuredToolParams;

/** A tool one model call discloses. */
interface DisclosedTool {
  /** The request's own entry for a deferred request tool, otherwise the skill tool. */
  tool: DisclosableTool;
  /** Index of the earliest skill read producing the tool; the disclosure is placed after it. */
  anchor: number;
  /**
   * The include name that produced a skill tool, for the tool-time lookup.
   * Absent for a deferred request tool, which is never gated.
   */
  includeName?: string;
}

/** Return a request tool's name, whether it is a tool instance or a provider object. */
function toolName(tool: RequestTool): string | undefined {
  if (isOpenAITool(tool)) return tool.function.name;
  return typeof tool.name === "string" ? tool.name : undefined;
}

/**
 * Disclose the tools the read skills' include names produce to one model call.
 *
 * Returns the request to send, and the record of the skill tools it
 * discloses, for the tool-time gate.
 */
async function discloseSkillTools<TRequest extends ModelRequest<any, any>>(
  request: TRequest,
  reads: readonly SkillRead[],
  resolver: UncheckedResolver,
): Promise<{ request: TRequest; record: Record<string, string> }> {
  // The last of a repeated name wins.
  const requestTools = new Map<string, RequestTool>();
  for (const tool of request.tools) {
    const name = toolName(tool);
    if (name !== undefined) requestTools.set(name, tool);
  }
  // A name a request tool claims is never passed to the resolver.
  const names = [
    ...new Set(
      reads.flatMap((read) =>
        read.includeNames.filter((name) => !requestTools.has(name)),
      ),
    ),
  ];
  const tools = await Promise.all(
    names.map((name) => callSkillToolResolver(resolver, name, request.runtime)),
  );
  const resolved = new Map(names.map((name, i) => [name, tools[i]]));
  const disclosed = planDisclosure(reads, requestTools, resolved);
  if (disclosed.size === 0) return { request, record: {} };

  const chatModel = await resolveChatModel(request.model, request.runtime);
  if (chatModel && getModelProvider(chatModel) === "anthropic") {
    withholdRootCombinatorTools(disclosed);
  }
  const gatedNames = [...disclosed.keys()]
    .filter((name) => disclosed.get(name)!.includeName !== undefined)
    .sort();
  const record = Object.fromEntries(
    gatedNames.map((name) => [name, disclosed.get(name)!.includeName!]),
  );
  if (disclosed.size === 0) return { request, record };
  const build = chatModel && inlineBlockBuilder(chatModel);
  if (build !== undefined) {
    return {
      request: {
        ...request,
        messages: discloseInMessages(request.messages, disclosed, build),
      },
      record,
    };
  }
  return {
    request: {
      ...request,
      tools: discloseInTools(request.tools, disclosed, gatedNames),
    },
    record,
  };
}

/**
 * Classify what each read skill's include names produce, anchoring each tool
 * at the earliest read producing it.
 *
 * An include name that matches a request tool's name produces that tool; any
 * other produces what the resolver returned for it. A produced tool whose name
 * a request tool has wins as that request tool, because it's the one that
 * runs: a deferred one is disclosed early, and a bound one adds nothing, since
 * the model already sees it. Tools are matched by name, never by identity,
 * because outer middleware such as tool search replaces the request's tools
 * with copies.
 */
function planDisclosure(
  reads: readonly SkillRead[],
  requestTools: ReadonlyMap<string, RequestTool>,
  resolved: ReadonlyMap<string, readonly ClientTool[]>,
): Map<string, DisclosedTool> {
  const disclosed = new Map<string, DisclosedTool>();
  const discloseIfDeferred = (name: string, anchor: number) => {
    const entry = requestTools.get(name);
    if (
      !disclosed.has(name) &&
      isLangChainTool(entry) &&
      entry.extras?.[DEFER_LOADING] === true
    ) {
      disclosed.set(name, { tool: entry, anchor });
    }
  };
  for (const { index, includeNames } of reads) {
    for (const includeName of includeNames) {
      if (requestTools.has(includeName)) {
        discloseIfDeferred(includeName, index);
        continue;
      }
      // Consider logging an include name that produces no tools once we have a proper logging solution
      for (const tool of resolved.get(includeName) ?? []) {
        if (disclosed.has(tool.name)) continue;
        if (requestTools.has(tool.name)) {
          discloseIfDeferred(tool.name, index);
        } else {
          disclosed.set(tool.name, { tool, anchor: index, includeName });
        }
      }
    }
  }
  return disclosed;
}

/**
 * Withhold each disclosed tool whose root input schema uses `oneOf`, `anyOf`
 * or `allOf`, which the Anthropic API rejects, failing the whole request, in
 * `tools` and inline alike. Withholding it on every path keeps the record
 * equal to what the model was shown.
 */
function withholdRootCombinatorTools(
  disclosed: Map<string, DisclosedTool>,
): void {
  for (const [name, { tool }] of disclosed) {
    const schema = anthropicDefinition(tool).input_schema;
    const keys = ANTHROPIC_ROOT_COMBINATORS.filter(
      (key) =>
        typeof schema === "object" &&
        schema !== null &&
        Object.prototype.hasOwnProperty.call(schema, key),
    );
    if (keys.length > 0) {
      // oxlint-disable-next-line no-console
      console.warn(
        `Not disclosing tool '${name}': its input_schema has a top-level ${keys.join("/")}, which the Anthropic API does not support`,
      );
      disclosed.delete(name);
    }
  }
}

/**
 * Insert one `SystemMessage` per insertion point, carrying the tools anchored
 * there, for models that accept tool definitions mid-conversation.
 *
 * Each message lands at the same index with the same bytes on every call while
 * its anchor stays visible, so the provider's cached prefix survives.
 */
function discloseInMessages(
  messages: readonly BaseMessage[],
  disclosed: ReadonlyMap<string, DisclosedTool>,
  build: BlockBuilder,
): BaseMessage[] {
  const namesByIndex = new Map<number, string[]>();
  for (const [name, { anchor }] of disclosed) {
    // Insert after the anchor's tool-result batch and any user messages queued
    // behind it: Anthropic needs a system message after a user turn and before
    // an assistant turn, and OpenAI needs it to keep its position. An empty
    // reply is skipped too, because Anthropic drops it.
    let index = anchor + 1;
    while (index < messages.length) {
      const message = messages[index];
      const emptyReply =
        AIMessage.isInstance(message) &&
        message.content.length === 0 &&
        !message.tool_calls?.length;
      if (
        !ToolMessage.isInstance(message) &&
        !HumanMessage.isInstance(message) &&
        !emptyReply
      ) {
        break;
      }
      index += 1;
    }
    namesByIndex.set(index, [...(namesByIndex.get(index) ?? []), name]);
  }
  const result = [...messages];
  // Indexes were computed against the unmodified list, so insert back to front.
  for (const index of [...namesByIndex.keys()].sort((a, b) => b - a)) {
    const blocks = namesByIndex
      .get(index)!
      .sort()
      .map((name) => build(disclosed.get(name)!.tool));
    // Authored in `content`: the standard-content path drops provider-native blocks.
    result.splice(index, 0, new SystemMessage({ content: blocks as never }));
  }
  return result;
}

/**
 * Return `requestTools` with deferred disclosures undeferred and skill tools
 * appended, for models that can't take tool definitions mid-conversation.
 *
 * A deferred tool is replaced by a plain spec rather than a copy: `createAgent`
 * rejects a request that swaps a registered tool for another instance of the
 * same name, and doesn't validate plain objects.
 */
function discloseInTools(
  requestTools: readonly RequestTool[],
  disclosed: ReadonlyMap<string, DisclosedTool>,
  gatedNames: readonly string[],
): RequestTool[] {
  const tools = requestTools.map((tool): RequestTool => {
    const name = toolName(tool);
    const entry = name === undefined ? undefined : disclosed.get(name);
    if (entry?.tool !== tool || entry.includeName !== undefined) return tool;
    const { description, schema, extras = {} } = entry.tool;
    const { [DEFER_LOADING]: _deferLoading, ...rest } = extras;
    return { name, description, schema, extras: rest };
  });
  return [...tools, ...gatedNames.map((name) => disclosed.get(name)!.tool)];
}

/** Return the model inside a `bind()` / `withConfig()` wrapper; chained calls merge into one. */
function unwrapBinding(model: unknown): unknown {
  return RunnableBinding.isRunnableBinding(model) ? model.bound : model;
}

/**
 * Return the concrete chat model a request will call, or `undefined` if it
 * isn't a chat model.
 *
 * Resolves a `ConfigurableModel`, which a string `model` always becomes, to
 * the instance it will call with this run's `configurable`. Without
 * configurable overrides that's the instance cached at creation: the instance
 * cache is keyed on the whole config, so passing `configurable`
 * unconditionally would build one per thread.
 */
async function resolveChatModel(
  model: ModelRequest["model"],
  runtime: Runtime<unknown>,
): Promise<BaseChatModel | undefined> {
  const current = unwrapBinding(model);
  if (!isConfigurableModel(current)) {
    return isBaseChatModel(current) ? current : undefined;
  }
  const configurable = runtime.configurable ?? {};
  const overrides = current._modelParams({ configurable });
  const instance = unwrapBinding(
    Object.keys(overrides).length > 0
      ? await current._getModelInstance({ configurable })
      : await current._getModelInstance(),
  );
  return isBaseChatModel(instance) ? instance : undefined;
}

/**
 * Duck-typed as langchain's own (unexported) `isConfigurableModel`, since an
 * `instanceof` check fails across copies of the package.
 */
function isConfigurableModel(model: unknown): model is ConfigurableModel {
  return (
    typeof model === "object" &&
    model !== null &&
    "_queuedMethodOperations" in model &&
    "_getModelInstance" in model &&
    typeof model._getModelInstance === "function"
  );
}

/**
 * Duck-typed as langchain's own (unexported) `isBaseChatModel`, since an
 * `instanceof` check fails across copies of `@langchain/core`.
 */
function isBaseChatModel(model: unknown): model is BaseChatModel {
  return (
    typeof model === "object" &&
    model !== null &&
    "_streamResponseChunks" in model &&
    "_llmType" in model &&
    typeof model._llmType === "function"
  );
}

/** Builds the provider-native block that makes one tool callable from its position on. */
type BlockBuilder = (tool: StructuredToolParams) => Record<string, unknown>;

/**
 * Return how `chatModel` is given a tool mid-conversation, or `undefined` if
 * it can't be.
 *
 * The profile's `midConversationTools` decides whether, and the provider
 * decides the block.
 */
function inlineBlockBuilder(
  chatModel: BaseChatModel,
): BlockBuilder | undefined {
  if (!chatModel.profile.midConversationTools) return undefined;
  switch (getModelProvider(chatModel)) {
    case "anthropic":
      return anthropicToolAddition;
    case "openai":
      return openaiAdditionalTools;
    default:
      return undefined;
  }
}

/**
 * Return the definition `ChatAnthropic` sends in `tools` for `tool`, without
 * `defer_loading` (a deferred definition would stay withheld) or
 * `cache_control` (a stray marker uses up a breakpoint).
 */
function anthropicDefinition(
  tool: StructuredToolParams,
): Record<string, unknown> {
  const definition: Record<string, unknown> = {
    name: tool.name,
    description: tool.description,
    input_schema: isInteropZodSchema(tool.schema)
      ? toJsonSchema(tool.schema)
      : tool.schema,
  };
  for (const key of ANTHROPIC_DEFINITION_EXTRAS) {
    if (tool.extras?.[key] !== undefined) definition[key] = tool.extras[key];
  }
  return definition;
}

/** Build the Anthropic `tool_addition` block carrying `tool`'s full definition. */
function anthropicToolAddition(
  tool: StructuredToolParams,
): Record<string, unknown> {
  return {
    type: "tool_addition",
    tool: { type: "tool_definition", definition: anthropicDefinition(tool) },
  };
}

/** Build the OpenAI Responses `additional_tools` item carrying `tool`'s function schema. */
function openaiAdditionalTools(
  tool: StructuredToolParams,
): Record<string, unknown> {
  return {
    type: "additional_tools",
    role: "developer",
    tools: [{ type: "function", ...convertToOpenAIFunction(tool) }],
  };
}

/**
 * Create backend-agnostic middleware for loading and exposing agent skills.
 *
 * This middleware loads skills from configurable backend sources and injects
 * skill metadata into the system prompt. It implements the progressive disclosure
 * pattern: skill names and descriptions are shown in the prompt, but the agent
 * reads full SKILL.md content only when needed.
 *
 * Skills are loaded once per thread and stored in state. To pick up skills
 * added, edited, or deleted since then, set `skillsMetadata` to `null`; the
 * next model call reloads every source:
 *
 * ```ts
 * await agent.updateState(config, { skillsMetadata: null });
 * // or as part of the next run's input
 * await agent.invoke({ messages, skillsMetadata: null }, config);
 * ```
 *
 * Loading happens in `beforeModel`, so the reload is served by the next model
 * call rather than the next run. A middleware of your own can therefore
 * invalidate from any hook — including mid-run, from `afterModel` — and see
 * the fresh list on the following call. See {@link skillsMetadataValue}.
 *
 * To guarantee the model gets a skill's instructions, for example when the
 * user names it, pass its name in `pinnedSkills`. Before the next model call,
 * each named skill's `SKILL.md`, without its frontmatter, is appended to the
 * conversation as its own `HumanMessage`, with `additional_kwargs.lc_source`
 * set to `"pinned_skill"` and the skill's `name`, `path` and `description`
 * under `additional_kwargs.skill`:
 *
 * ```ts
 * await agent.invoke(
 *   {
 *     messages: [new HumanMessage("/write-tests /house-style for auth.py")],
 *     pinnedSkills: ["write-tests", "house-style"],
 *   },
 *   config,
 * );
 * ```
 *
 * Pins resolve against the skills loaded for the thread, so reset
 * `skillsMetadata` in the same input to pin a skill added since. A pin only
 * reads a `SKILL.md` in one of `sources`; one whose `path` is elsewhere is
 * skipped. See
 * {@link pinnedSkillsValue}.
 *
 * ## Skill tools
 *
 * A skill can list the tools its instructions use, separated by spaces, under
 * `metadata.include_tools` in its `SKILL.md` frontmatter:
 *
 * ```yaml
 * metadata:
 *   include_tools: create_customer_request list_customer_requests
 * ```
 *
 * Pass those tools as `tools`, either as an array or as a
 * {@link SkillToolResolver} that looks them up by name when a skill is read
 * or pinned, so one name can stand for a family of tools whose real names are
 * only known at runtime. The model sees a skill tool only after it reads, with
 * `read_file`, a skill that lists it, or the skill is pinned, and only while
 * that read or pin stays in the conversation it is sent; compaction that drops
 * the read or pin withdraws the tool.
 * Until then, calling the tool fails with the standard invalid-tool error and
 * the tool doesn't run. This controls what is in the model's context; it is
 * not a security boundary, since the model can read any `SKILL.md` at any
 * time.
 *
 * `include_tools` can also name a tool passed to the agent rather than to this
 * middleware. That tool wins over a skill tool of the same name. If it is
 * deferred (`extras: { defer_loading: true }`), reading or pinning the skill
 * discloses it early, and it stays deferred and searchable; if it is bound,
 * nothing changes.
 *
 *
 * @param options - Configuration options
 * @returns AgentMiddleware for skills loading and injection
 * @throws {ConfigurationError} If `tools` is neither an array nor a
 *   function (`SKILL_TOOLS_UNSUPPORTED_TYPE`), an entry isn't a client tool
 *   (`SKILL_TOOLS_UNSUPPORTED_TYPE`), or two entries share a name
 *   (`SKILL_TOOLS_DUPLICATE_NAME`).
 *
 * @example
 * ```typescript
 * const middleware = createSkillsMiddleware({
 *   backend: new FilesystemBackend({ rootDir: "/" }),
 *   sources: ["/skills/user/", "/skills/project/"],
 * });
 * ```
 */
export function createSkillsMiddleware<TContext = unknown>(
  options: SkillsMiddlewareOptions<TContext>,
) {
  const { backend, sources } = options;
  const permissions = [...(options.permissions ?? [])];
  validatePermissionPaths(permissions);
  const skillToolResolver = toSkillToolResolver(options.tools);
  // Without skill tools no model call is shown one, so the record stays empty.
  const hasSkillTools =
    typeof options.tools === "function" ||
    (Array.isArray(options.tools) && options.tools.length > 0);

  const middleware = createMiddleware({
    name: "SkillsMiddleware",
    tracePolicy: { processInputs: omitPayload },
    stateSchema: SkillsStateSchema,

    async beforeModel(state) {
      // What state holds for this thread:
      // - missing, `undefined` or `null`: not loaded, or the caller reset it.
      //   Load every source.
      // - `[]`: loaded, and the sources contain no skills. Keep it.
      // - a non-empty list: loaded. Keep it.
      const needsLoad =
        state.skillsMetadata === null || state.skillsMetadata === undefined;
      const pinnedNames = state.pinnedSkills ?? [];
      if (!needsLoad && pinnedNames.length === 0) {
        return undefined;
      }

      const resolvedBackend = await resolveBackend(backend, {
        state,
      });
      const skillsMetadata =
        state.skillsMetadata ?? (await loadSkills(resolvedBackend, sources));
      if (pinnedNames.length === 0) {
        return { skillsMetadata };
      }

      // Pins resolve against the list this call just loaded, if it loaded one.
      const messages = await buildPinnedSkillMessages(
        resolvedBackend,
        pinnedNames,
        skillsMetadata,
        sources,
        permissions,
      );
      return {
        ...(needsLoad && { skillsMetadata }),
        ...(messages.length > 0 && { messages }),
        pinnedSkills: new Overwrite([]),
      };
    },

    async wrapModelCall(request, handler) {
      // Populated by beforeModel, which runs as its own graph node - its
      // state update is committed before the model node reads it.
      const skillsMetadata: SkillMetadata[] =
        (request.state?.skillsMetadata as SkillMetadata[]) || [];

      // Format skills section
      const skillsLocations = formatSkillsLocations(sources);
      const skillsList = formatSkillsList(skillsMetadata, sources);
      const resolvedBackend =
        typeof backend === "function"
          ? await resolveBackend(backend, {
              ...request.runtime,
              state: request.state,
            })
          : backend;
      const skillScriptUsage = isSandboxBackend(resolvedBackend)
        ? "You can read or execute scripts using their resolved paths. Only execute scripts whose paths are accessible to the shell; translate host-mapped paths when needed. Read backend-only virtual files with `read_file` instead."
        : "Read scripts with `read_file`; this backend does not support execution.";

      const skillsSection = SKILLS_SYSTEM_PROMPT.replace(
        "{skill_script_usage}",
        skillScriptUsage,
      )
        .replace("{skills_locations}", skillsLocations)
        .replace("{skills_list}", skillsList);

      // Combine with existing system message
      const newSystemMessage = request.systemMessage.concat(skillsSection);

      const prompted = { ...request, systemMessage: newSystemMessage };
      const reads = findSkillReads(request.messages, skillsMetadata);
      // No read of a skill naming tools: nothing to resolve or disclose.
      const { request: disclosed, record } =
        reads.length === 0
          ? { request: prompted, record: {} }
          : await discloseSkillTools(prompted, reads, skillToolResolver);
      const response = await handler(disclosed);
      // Without skill tools the record is always empty, so write it only to
      // clear one an earlier build with skill tools left.
      const stored = request.state._skillToolsDisclosed;
      if (!hasSkillTools && Object.keys(stored ?? {}).length === 0) {
        return response;
      }
      // A structured response comes back as a state update rather than an
      // AIMessage, and normally ends the run. Return it as built: a Command
      // would keep only the model's AIMessage, and a retry within the step
      // would write the structured response twice. The record keeps its
      // previous value, which no tool call reads after the run ends.
      if (
        typeof response === "object" &&
        response !== null &&
        "structuredResponse" in response
      ) {
        return response;
      }
      // Otherwise written on every call, `{}` included, so the tool-time gate
      // admits exactly the skill tools this call was shown, and a record left
      // by an earlier build never outlives the next model call.
      return new Command({ update: { _skillToolsDisclosed: record } });
    },

    async wrapToolCall(request, handler) {
      // A registered tool, or one an outer middleware supplied: not ours.
      if (request.tool !== undefined) return handler(request);
      const name = request.toolCall.name;
      const record = request.state._skillToolsDisclosed ?? {};
      const includeName = Object.hasOwn(record, name)
        ? record[name]
        : undefined;
      // Not shown to the latest model call: the tool node answers with its
      // standard invalid-tool error, which lists only registered tools.
      if (includeName === undefined) return handler(request);
      const tools = await callSkillToolResolver(
        skillToolResolver,
        includeName,
        request.runtime,
      );
      const tool = tools.find((candidate) => candidate.name === name);
      if (tool === undefined) {
        console.warn(
          `Skill tool '${name}' was disclosed via '${includeName}', but the resolver no longer returns it`,
        );
        return handler(request);
      }
      return handler({ ...request, tool });
    },
  });
  const hook: SkillsPermissionsHook = {
    permissions,
    withPermissions: (rules) =>
      createSkillsMiddleware({ ...options, permissions: rules }),
  };
  Object.defineProperty(middleware, SKILLS_PERMISSIONS, { value: hook });
  return middleware;
}

/**
 * The middleware value returned by {@link createSkillsMiddleware}.
 *
 * Exported so `createDeepAgent` can splice the skills state (`skillsMetadata`)
 * into an agent's inferred state when the `skills` option is present, without
 * the caller having to mount the middleware by hand.
 */
export type SkillsMiddleware = ReturnType<typeof createSkillsMiddleware>;

/** Whether two lists of permission rules are the same rules, in the same order. */
function samePermissions(
  a: readonly FilesystemPermission[],
  b: readonly FilesystemPermission[],
): boolean {
  const key = (rules: readonly FilesystemPermission[]) =>
    JSON.stringify(
      rules.map((rule) => [rule.operations, rule.paths, rule.mode ?? "allow"]),
    );
  return key(a) === key(b);
}

/**
 * Return `middleware` pinning skills under the agent's permission `rules`.
 *
 * A skills middleware built without rules is rebuilt with them. One built
 * with the same rules, or any middleware {@link createSkillsMiddleware} didn't
 * build, is returned as is: that includes a copy made by spreading one, which
 * keeps only the rules it was built with.
 *
 * @throws {ConfigurationError} If `middleware` has rules that differ from
 *   `rules` (`SKILLS_PERMISSIONS_CONFLICT`).
 * @internal
 */
export function withSkillsPermissions(
  middleware: _AgentMiddleware,
  rules: readonly FilesystemPermission[],
): _AgentMiddleware {
  const hook = (middleware as { [SKILLS_PERMISSIONS]?: SkillsPermissionsHook })[
    SKILLS_PERMISSIONS
  ];
  if (hook === undefined || rules.length === 0) return middleware;
  if (hook.permissions.length === 0) return hook.withPermissions(rules);
  if (!samePermissions(hook.permissions, rules)) {
    throw new ConfigurationError(
      "SkillsMiddleware permissions conflict with the agent permissions; use the same rules or omit middleware permissions.",
      "SKILLS_PERMISSIONS_CONFLICT",
    );
  }
  return middleware;
}
