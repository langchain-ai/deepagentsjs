import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { MemorySaver, InMemoryStore, StateSchema } from "@langchain/langgraph";
import { createAgent, createMiddleware } from "langchain";

import {
  createSkillsMiddleware,
  skillsMetadataValue,
  MAX_SKILL_COMPATIBILITY_LENGTH,
  validateSkillName,
  validateModulePath,
  parseSkillMetadataFromContent,
  validateMetadata,
  formatSkillAnnotations,
  formatSkillsList,
  type SkillMetadata,
  type SkillMetadataEntry,
} from "./skills.js";
import { createFileData } from "../backends/utils.js";
import { createDeepAgent } from "../agent.js";
import { createMockBackend } from "./test.js";
import { StoreBackend } from "../backends/store.js";
import type {
  BackendProtocol,
  BackendProtocolV2,
  BackendRuntime,
} from "../backends/protocol.js";

const VALID_SKILL_CONTENT = `---
name: web-research
description: Structured approach to conducting thorough web research
---

# Web Research Skill

## When to Use
- User asks you to research a topic
`;

const VALID_SKILL_CONTENT_2 = `---
name: code-review
description: Systematic code review process with best practices
---

# Code Review Skill

## Steps
1. Check for bugs
2. Check for style
`;

/** Minimal valid SKILL.md whose frontmatter name matches its directory. */
function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: The ${name} skill\n---\n`;
}

/** Skill names from a state update or agent result, in load order. */
function skillNames(value: unknown): string[] {
  const entries =
    (value as { skillsMetadata?: SkillMetadataEntry[] } | undefined)
      ?.skillsMetadata ?? [];
  return entries.map((entry) => entry.name);
}

/**
 * Helper to extract the system prompt of every model call the spy recorded,
 * in call order. The system message can have content as a string or as an
 * array of content blocks; `.text` flattens both.
 */
function getSystemPromptsFromSpy(
  invokeSpy: ReturnType<typeof vi.spyOn>,
): string[] {
  return invokeSpy.mock.calls.map((call: unknown[]) => {
    const messages = call?.[0] as BaseMessage[] | undefined;
    const systemMessage = messages?.find(SystemMessage.isInstance);
    return systemMessage?.text ?? "";
  });
}

/**
 * Helper to extract system prompt content from the most recent model call.
 */
function getSystemPromptFromSpy(
  invokeSpy: ReturnType<typeof vi.spyOn>,
): string {
  const prompts = getSystemPromptsFromSpy(invokeSpy);
  return prompts[prompts.length - 1] ?? "";
}

/** Wraps a backend so a test can count how many directories it lists. */
function countListings(backend: BackendProtocolV2) {
  let listings = 0;
  const countingBackend: BackendProtocolV2 = {
    ...backend,
    ls: (path: string) => {
      listings += 1;
      return backend.ls(path);
    },
  };
  return { backend: countingBackend, listings: () => listings };
}

/** Writes a minimal SKILL.md for `name` into a StoreBackend namespace. */
function putSkill(store: InMemoryStore, namespace: string[], name: string) {
  const now = new Date().toISOString();
  return store.put(namespace, `/skills/${name}/SKILL.md`, {
    content: skillMd(name),
    mimeType: "text/plain",
    created_at: now,
    modified_at: now,
  });
}

describe("createSkillsMiddleware", () => {
  describe("beforeModel", () => {
    it("should load skills from configured sources", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result).toBeDefined();
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].name).toBe("web-research");
      expect(result?.skillsMetadata[0].description).toBe(
        "Structured approach to conducting thorough web research",
      );
      expect(result?.skillsMetadata[0].path).toBe(
        "/skills/user/web-research/SKILL.md",
      );
    });

    it("should load skills from multiple sources", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
          "/skills/project/code-review/SKILL.md": VALID_SKILL_CONTENT_2,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
          "/skills/project/": [{ name: "code-review", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/", "/skills/project/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result).toBeDefined();
      expect(result?.skillsMetadata).toHaveLength(2);
      expect(result?.skillsMetadata.map((s: any) => s.name).sort()).toEqual([
        "code-review",
        "web-research",
      ]);
    });

    it("should override earlier sources with later sources (last wins)", async () => {
      const userSkillContent = `---
name: web-research
description: User version of web research
---
# User Skill`;

      const projectSkillContent = `---
name: web-research
description: Project version of web research
---
# Project Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": userSkillContent,
          "/skills/project/web-research/SKILL.md": projectSkillContent,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
          "/skills/project/": [{ name: "web-research", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/", "/skills/project/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result).toBeDefined();
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].description).toBe(
        "Project version of web research",
      );
    });

    it("should handle empty sources gracefully", async () => {
      const mockBackend = createMockBackend({
        files: {},
        directories: {
          "/skills/empty/": [],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/empty/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result).toBeDefined();
      expect(result?.skillsMetadata).toEqual([]);
    });

    it("should skip skills without SKILL.md", async () => {
      const mockBackend = createMockBackend({
        files: {
          // No SKILL.md file
        },
        directories: {
          "/skills/user/": [{ name: "incomplete-skill", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result?.skillsMetadata).toEqual([]);
    });

    it("should skip skills with invalid frontmatter", async () => {
      const invalidContent = `# No YAML frontmatter
This skill has no valid frontmatter.`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/invalid/SKILL.md": invalidContent,
        },
        directories: {
          "/skills/user/": [{ name: "invalid", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result?.skillsMetadata).toEqual([]);
    });

    it("should skip if skillsMetadata already in state", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      const existingMetadata = [
        { name: "cached", description: "cached skill" },
      ];
      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({
        skillsMetadata: existingMetadata,
      });

      expect(result).toBeUndefined();
    });

    it("should work with backend factory function", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/factory/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/factory/": [{ name: "web-research", type: "directory" }],
        },
      });

      const backendFactory = vi.fn().mockReturnValue(mockBackend);

      const middleware = createSkillsMiddleware({
        backend: backendFactory,
        sources: ["/skills/factory/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(backendFactory).toHaveBeenCalled();
      expect(result?.skillsMetadata).toHaveLength(1);
    });

    it("should skip skills exceeding MAX_SKILL_FILE_SIZE (10MB)", async () => {
      // Create a skill content larger than 10MB
      const largeFrontmatter = `---
name: large-skill
description: A skill with very large content
---
`;
      const largeContent = largeFrontmatter + "x".repeat(10 * 1024 * 1024 + 1); // 10MB + 1 byte

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/large-skill/SKILL.md": largeContent,
        },
        directories: {
          "/skills/user/": [{ name: "large-skill", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should skip the large skill
      expect(result?.skillsMetadata).toEqual([]);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("content too large"),
      );

      consoleWarnSpy.mockRestore();
    });

    it("should continue loading from other sources when one source fails", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/good/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/good/": [{ name: "web-research", type: "directory" }],
          // /skills/bad/ not in directories, so ls will fail
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/bad/", "/skills/good/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should load from /skills/good/ even though /skills/bad/ failed
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].name).toBe("web-research");
    });

    it("should use backend.read() fallback when downloadFiles is not available", async () => {
      const mockBackend = {
        async ls(dirPath: string) {
          if (dirPath === "/skills/user/") {
            return {
              files: [
                {
                  path: "web-research/",
                  is_dir: true,
                },
              ],
            };
          }
          return { files: [] };
        },
        async read(path: string) {
          if (path === "/skills/user/web-research/SKILL.md") {
            return { content: VALID_SKILL_CONTENT };
          }
          return { error: "Error: file not found" };
        },
        // downloadFiles is NOT defined
        readFiles: vi.fn(),
        write: vi.fn(),
        edit: vi.fn(),
        grep: vi.fn(),
      } as unknown as BackendProtocol;

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].name).toBe("web-research");
    });

    it("should skip skill when backend.read() returns error", async () => {
      const mockBackend = {
        async ls(dirPath: string) {
          if (dirPath === "/skills/user/") {
            return {
              files: [
                {
                  path: "broken-skill/",
                  is_dir: true,
                },
              ],
            };
          }
          return { files: [] };
        },
        async read(_path: string) {
          return { error: "Error: permission denied" };
        },
        readFiles: vi.fn(),
        write: vi.fn(),
        edit: vi.fn(),
        grep: vi.fn(),
      } as unknown as BackendProtocol;

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should skip the skill that returned error
      expect(result?.skillsMetadata).toEqual([]);
    });

    it("should not reload when skills are already loaded", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
        },
      });

      const { backend: countingBackend, listings } = countListings(mockBackend);

      const middleware = createSkillsMiddleware({
        backend: countingBackend,
        sources: ["/skills/user/"],
      });

      // First call - should load skills
      // @ts-expect-error - typing issue in LangChain
      const result1 = await middleware.beforeModel?.({});
      expect(skillNames(result1)).toEqual(["web-research"]);
      expect(listings()).toBe(1);

      // Second call with those skills in state - should skip the reload
      // without going back to the backend.
      // @ts-expect-error - typing issue in LangChain
      const result2 = await middleware.beforeModel?.(result1);
      expect(result2).toBeUndefined();
      expect(listings()).toBe(1);
    });

    it.each([null, undefined])(
      "should load skills when skillsMetadata is %s",
      async (skillsMetadata) => {
        const mockBackend = createMockBackend({
          files: {
            "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
          },
          directories: {
            "/skills/user/": [{ name: "web-research", type: "directory" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/user/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({ skillsMetadata });

        expect(skillNames(result)).toEqual(["web-research"]);
      },
    );

    it("should not reload when a previous load found no skills", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
        },
      });

      const { backend: countingBackend, listings } = countListings(mockBackend);

      const middleware = createSkillsMiddleware({
        backend: countingBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({ skillsMetadata: [] });

      expect(result).toBeUndefined();
      expect(listings()).toBe(0);
    });

    it("should load skills per invocation rather than once per middleware instance", async () => {
      // A backend resolved from the runtime models StateBackend, whose files
      // live in per-thread graph state. One middleware instance serves every
      // thread, so each invocation must load the skills its own state holds.
      const backendForState = (runtime: BackendRuntime) => {
        const name = (runtime.state as { skill?: string }).skill ?? "";
        return createMockBackend({
          files: { [`/skills/user/${name}/SKILL.md`]: skillMd(name) },
          directories: { "/skills/user/": [{ name, type: "directory" }] },
        });
      };

      const middleware = createSkillsMiddleware({
        backend: backendForState,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const threadA = await middleware.beforeModel?.({ skill: "alpha" });
      // @ts-expect-error - typing issue in LangChain
      const threadB = await middleware.beforeModel?.({ skill: "beta" });

      expect(skillNames(threadA)).toEqual(["alpha"]);
      expect(skillNames(threadB)).toEqual(["beta"]);
    });

    it("should skip reload when skillsMetadata exists in checkpoint state", async () => {
      const mockBackend = createMockBackend({
        files: {},
        directories: {},
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // Simulate checkpoint restore scenario
      const checkpointState = {
        skillsMetadata: [
          {
            name: "restored-skill",
            description: "Restored from checkpoint",
            path: "/skills/user/restored-skill/SKILL.md",
          },
        ],
      };

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.(checkpointState);

      // Should return undefined (not reload)
      expect(result).toBeUndefined();
    });

    it("should truncate description exceeding 1024 characters", async () => {
      const longDescription = "A".repeat(1100); // 1100 chars (exceeds 1024 limit)
      const skillContent = `---
name: long-desc-skill
description: ${longDescription}
---

# Long Description Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/long-desc-skill/SKILL.md": skillContent,
        },
        directories: {
          "/skills/user/": [{ name: "long-desc-skill", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should truncate to 1024 characters
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].description).toHaveLength(1024);
      expect(result?.skillsMetadata[0].description).toBe("A".repeat(1024));
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Description exceeds 1024 characters"),
      );

      consoleWarnSpy.mockRestore();
    });

    it("should warn when skill name does not match directory name", async () => {
      const skillContent = `---
name: different-name
description: Skill with mismatched name
---

# Mismatched Name Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/actual-dir-name/SKILL.md": skillContent,
        },
        directories: {
          "/skills/user/": [{ name: "actual-dir-name", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should still load the skill (warning only, backwards compatible)
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].name).toBe("different-name");
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("does not follow Agent Skills specification"),
      );
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("must match directory name"),
      );

      consoleWarnSpy.mockRestore();
    });

    it("should warn when skill name has invalid format", async () => {
      const skillContent = `---
name: Invalid_Name_With_Underscores
description: Skill with invalid name format
---

# Invalid Name Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/Invalid_Name_With_Underscores/SKILL.md": skillContent,
        },
        directories: {
          "/skills/user/": [
            { name: "Invalid_Name_With_Underscores", type: "directory" },
          ],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should still load the skill (warning only)
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("does not follow Agent Skills specification"),
      );
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("lowercase alphanumeric with single hyphens"),
      );

      consoleWarnSpy.mockRestore();
    });

    it("should parse license and compatibility from frontmatter", async () => {
      const skillContent = `---
name: licensed-skill
description: A skill with license and compatibility info
license: MIT
compatibility: node >= 18
---

# Licensed Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/licensed-skill/SKILL.md": skillContent,
        },
        directories: {
          "/skills/user/": [{ name: "licensed-skill", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].license).toBe("MIT");
      expect(result?.skillsMetadata[0].compatibility).toBe("node >= 18");
    });

    it("should parse allowed-tools from frontmatter", async () => {
      const skillContent = `---
name: tools-skill
description: A skill with allowed tools
allowed-tools: read_file write_file grep
---

# Tools Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/tools-skill/SKILL.md": skillContent,
        },
        directories: {
          "/skills/user/": [{ name: "tools-skill", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].allowedTools).toEqual([
        "read_file",
        "write_file",
        "grep",
      ]);
    });

    it("should skip skill with YAML parse error", async () => {
      const skillContent = `---
name: broken-yaml
description: [invalid yaml syntax: unclosed bracket
---

# Broken YAML Skill`;

      const mockBackend = createMockBackend({
        files: {
          "/skills/user/broken-yaml/SKILL.md": skillContent,
        },
        directories: {
          "/skills/user/": [{ name: "broken-yaml", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should skip the skill with YAML error
      expect(result?.skillsMetadata).toEqual([]);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Invalid YAML"),
        expect.anything(),
      );

      consoleWarnSpy.mockRestore();
    });

    it("should normalize Unix paths without trailing slash", async () => {
      // Unix paths use forward slashes
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user"], // No trailing slash
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should normalize path (adding trailing /) and load skill successfully
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].name).toBe("web-research");
      expect(result?.skillsMetadata[0].path).toBe(
        "/skills/user/web-research/SKILL.md",
      );
    });

    it("should handle Windows-style backslash paths", async () => {
      const mockBackend = createMockBackend({
        files: {
          "C:\\skills\\user\\web-research\\SKILL.md": VALID_SKILL_CONTENT,
        },
        directories: {
          "C:\\skills\\user\\": [{ name: "web-research", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["C:\\skills\\user"], // No trailing backslash
      });

      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.({});

      // Should normalize path (adding trailing \) and load skill successfully
      expect(result?.skillsMetadata).toHaveLength(1);
      expect(result?.skillsMetadata[0].name).toBe("web-research");
      expect(result?.skillsMetadata[0].path).toBe(
        "C:\\skills\\user\\web-research\\SKILL.md",
      );
    });

    describe("direct skill path mode", () => {
      it("should load a skill when source is a direct skill directory", async () => {
        const mockBackend = createMockBackend({
          files: {
            "/skills/web-research/SKILL.md": VALID_SKILL_CONTENT,
          },
          directories: {
            // Source points directly at the skill dir; SKILL.md is a file entry
            "/skills/web-research/": [{ name: "SKILL.md", type: "file" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/web-research/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toHaveLength(1);
        expect(result?.skillsMetadata[0].name).toBe("web-research");
        expect(result?.skillsMetadata[0].description).toBe(
          "Structured approach to conducting thorough web research",
        );
        expect(result?.skillsMetadata[0].path).toBe(
          "/skills/web-research/SKILL.md",
        );
      });

      it("should load multiple skills from a list of direct skill paths", async () => {
        const mockBackend = createMockBackend({
          files: {
            "/skills/web-research/SKILL.md": VALID_SKILL_CONTENT,
            "/skills/code-review/SKILL.md": VALID_SKILL_CONTENT_2,
          },
          directories: {
            "/skills/web-research/": [{ name: "SKILL.md", type: "file" }],
            "/skills/code-review/": [{ name: "SKILL.md", type: "file" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/web-research/", "/skills/code-review/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toHaveLength(2);
        expect(result?.skillsMetadata.map((s: any) => s.name).sort()).toEqual([
          "code-review",
          "web-research",
        ]);
      });

      it("should mix direct skill paths and parent directory sources", async () => {
        const mockBackend = createMockBackend({
          files: {
            "/skills/web-research/SKILL.md": VALID_SKILL_CONTENT,
            "/skills/shared/code-review/SKILL.md": VALID_SKILL_CONTENT_2,
          },
          directories: {
            "/skills/web-research/": [{ name: "SKILL.md", type: "file" }],
            "/skills/shared/": [{ name: "code-review", type: "directory" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/shared/", "/skills/web-research/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toHaveLength(2);
        expect(result?.skillsMetadata.map((s: any) => s.name).sort()).toEqual([
          "code-review",
          "web-research",
        ]);
      });

      it("should use directory name as skill name (for spec validation)", async () => {
        const mockBackend = createMockBackend({
          files: {
            "/skills/web-research/SKILL.md": VALID_SKILL_CONTENT,
          },
          directories: {
            "/skills/web-research/": [{ name: "SKILL.md", type: "file" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/web-research/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        // directoryName extracted from source path must match the skill name
        expect(result?.skillsMetadata[0].name).toBe("web-research");
      });

      it("should skip direct skill path when SKILL.md content is invalid", async () => {
        const invalidContent = `# No YAML frontmatter here`;

        const mockBackend = createMockBackend({
          files: {
            "/skills/bad-skill/SKILL.md": invalidContent,
          },
          directories: {
            "/skills/bad-skill/": [{ name: "SKILL.md", type: "file" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/bad-skill/"],
        });

        const consoleWarnSpy = vi
          .spyOn(console, "warn")
          .mockImplementation(() => {});

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toEqual([]);
        consoleWarnSpy.mockRestore();
      });

      it("should normalize direct skill path without trailing slash", async () => {
        const mockBackend = createMockBackend({
          files: {
            "/skills/web-research/SKILL.md": VALID_SKILL_CONTENT,
          },
          directories: {
            "/skills/web-research/": [{ name: "SKILL.md", type: "file" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/web-research"], // no trailing slash
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toHaveLength(1);
        expect(result?.skillsMetadata[0].name).toBe("web-research");
      });

      it("should use read() fallback when downloadFiles is not available (direct path)", async () => {
        const mockBackend = {
          async lsInfo(dirPath: string) {
            if (dirPath === "/skills/web-research/") {
              return [{ path: "SKILL.md", is_dir: false }];
            }
            return [];
          },
          async read(path: string) {
            if (path === "/skills/web-research/SKILL.md") {
              return VALID_SKILL_CONTENT;
            }
            return "Error: file not found";
          },
          // downloadFiles is NOT defined
          readFiles: vi.fn(),
          write: vi.fn(),
          edit: vi.fn(),
          grep: vi.fn(),
        } as unknown as BackendProtocol;

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          sources: ["/skills/web-research/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toHaveLength(1);
        expect(result?.skillsMetadata[0].name).toBe("web-research");
      });

      it("should apply last-wins override when direct and parent-dir sources define the same skill", async () => {
        const overriddenContent = `---
name: web-research
description: Overridden version of web research
---
# Overridden`;

        const mockBackend = createMockBackend({
          files: {
            "/skills/shared/web-research/SKILL.md": VALID_SKILL_CONTENT,
            "/skills/web-research/SKILL.md": overriddenContent,
          },
          directories: {
            "/skills/shared/": [{ name: "web-research", type: "directory" }],
            "/skills/web-research/": [{ name: "SKILL.md", type: "file" }],
          },
        });

        const middleware = createSkillsMiddleware({
          backend: mockBackend,
          // direct path is listed last → should win
          sources: ["/skills/shared/", "/skills/web-research/"],
        });

        // @ts-expect-error - typing issue in LangChain
        const result = await middleware.beforeModel?.({});

        expect(result?.skillsMetadata).toHaveLength(1);
        expect(result?.skillsMetadata[0].description).toBe(
          "Overridden version of web research",
        );
      });
    });
  });

  describe("wrapModelCall", () => {
    it.each(["locations", "list"])(
      "customizes the skills %s without changing the other section",
      async (section) => {
        const sources = ["/skills/"];
        const skill = {
          name: "web-research",
          description: "Research the web",
          path: "/skills/web-research/SKILL.md",
        };
        const formatSkillsLocations = vi.fn(() => "Sources: {skills_list}");
        const formatSkillsList = vi.fn(() => "- web-research: $&");
        const middleware = createSkillsMiddleware({
          backend: createMockBackend(),
          sources,
          ...(section === "locations"
            ? { formatSkillsLocations }
            : { formatSkillsList }),
        });
        const model = new FakeListChatModel({ responses: ["Done"] });
        const spy = vi.spyOn(FakeListChatModel.prototype, "invoke");
        const agent = createAgent({ model, middleware: [middleware] });

        const prompt = await (async () => {
          try {
            await agent.invoke({
              messages: [new HumanMessage("Hi")],
              skillsMetadata: [skill],
            });
            return getSystemPromptFromSpy(spy);
          } finally {
            spy.mockRestore();
          }
        })();
        if (section === "locations") {
          expect(formatSkillsLocations).toHaveBeenCalledWith(sources);
          expect(prompt).toContain("Sources: {skills_list}");
          expect(prompt).toContain("- **web-research**: Research the web");
        } else {
          expect(formatSkillsList).toHaveBeenCalledWith([skill], sources);
          expect(prompt).toContain("**Skills Skills**: `/skills/`");
          expect(prompt).toContain("- web-research: $&");
        }
      },
    );

    it.each([
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ])(
      "matches script guidance to execution=%s, factory=%s",
      async (executable, factory) => {
        const backend = {
          ...createMockBackend(),
          ...(executable && {
            id: "skills-test",
            execute: vi.fn().mockResolvedValue({ output: "", exitCode: 0 }),
          }),
        };
        const middleware = createSkillsMiddleware({
          backend: factory ? () => backend : backend,
          sources: ["/skills/"],
        });
        const model = new FakeListChatModel({ responses: ["Done"] });
        const spy = vi.spyOn(FakeListChatModel.prototype, "invoke");
        const agent = createAgent({ model, middleware: [middleware] });

        await agent.invoke({
          messages: [new HumanMessage("Hi")],
          skillsMetadata: [],
        });

        const prompt = getSystemPromptFromSpy(spy);
        spy.mockRestore();
        expect(prompt.includes("You can read or execute scripts")).toBe(
          executable,
        );
        expect(prompt.includes("this backend does not support execution")).toBe(
          !executable,
        );
        expect(prompt).toContain(
          "against the directory containing its SKILL.md",
        );
        expect(prompt).not.toContain("{skill_script_usage}");
        if (executable) {
          expect(prompt).toContain(
            "Read backend-only virtual files with `read_file` instead",
          );
        }
      },
    );

    it("passes the model call's runtime and state to a backend factory", async () => {
      const executable = {
        ...createMockBackend(),
        id: "skills-test",
        execute: vi.fn().mockResolvedValue({ output: "", exitCode: 0 }),
      };
      const factory = vi.fn((runtime: BackendRuntime) =>
        (runtime.context as { userId?: string } | undefined)?.userId === "u1"
          ? executable
          : createMockBackend(),
      );
      const middleware = createSkillsMiddleware({
        backend: factory,
        sources: ["/skills/"],
      });
      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const state = { skillsMetadata: [] };
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state,
        runtime: { context: { userId: "u1" } },
      };

      await middleware.wrapModelCall!(request, mockHandler);

      expect(factory.mock.calls[0][0].state).toBe(state);
      expect(mockHandler.mock.calls[0][0].systemMessage.text).toContain(
        "You can read or execute scripts",
      );
    });

    it("should inject skills into system prompt", () => {
      const middleware = createSkillsMiddleware({
        backend: createMockBackend({ files: {}, directories: {} }),
        sources: ["/skills/user/", "/skills/project/"],
      });

      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state: {
          skillsMetadata: [
            {
              name: "web-research",
              description: "Research the web",
              path: "/skills/user/web-research/SKILL.md",
            },
          ],
        },
      };

      middleware.wrapModelCall!(request, mockHandler);

      expect(mockHandler).toHaveBeenCalled();
      const modifiedRequest = mockHandler.mock.calls[0][0];
      expect(modifiedRequest.systemMessage.text).toContain("Skills System");
      expect(modifiedRequest.systemMessage.text).toContain("web-research");
      expect(modifiedRequest.systemMessage.text).toContain("Research the web");
      expect(modifiedRequest.systemMessage.text).toContain(
        "/skills/user/web-research/SKILL.md",
      );
    });

    it("should show message when no skills available", () => {
      const middleware = createSkillsMiddleware({
        backend: createMockBackend({ files: {}, directories: {} }),
        sources: ["/skills/user/"],
      });

      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state: { skillsMetadata: [] },
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      expect(modifiedRequest.systemMessage.text).toContain(
        "No skills available yet",
      );
    });

    it("should show priority indicator for last source", () => {
      const middleware = createSkillsMiddleware({
        backend: createMockBackend({ files: {}, directories: {} }),
        sources: ["/skills/user/", "/skills/project/"],
      });

      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state: { skillsMetadata: [] },
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      // Last source should have "higher priority" indicator
      expect(modifiedRequest.systemMessage.text).toContain("(higher priority)");
      // Should show project source with priority
      expect(modifiedRequest.systemMessage.text).toContain("Project Skills");
      expect(modifiedRequest.systemMessage.text).toContain("/skills/project/");
    });

    it("should show allowed tools for skills that have them", () => {
      const middleware = createSkillsMiddleware({
        backend: createMockBackend({ files: {}, directories: {} }),
        sources: ["/skills/user/"],
      });

      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state: {
          skillsMetadata: [
            {
              name: "web-research",
              description: "Research the web",
              path: "/skills/user/web-research/SKILL.md",
              allowedTools: ["search_web", "fetch_url"],
            },
          ],
        },
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      expect(modifiedRequest.systemMessage.text).toContain("Allowed tools:");
      expect(modifiedRequest.systemMessage.text).toContain("search_web");
      expect(modifiedRequest.systemMessage.text).toContain("fetch_url");
    });

    it("should not show allowed tools line if skill has no allowed tools", () => {
      const middleware = createSkillsMiddleware({
        backend: createMockBackend({ files: {}, directories: {} }),
        sources: ["/skills/user/"],
      });

      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state: {
          skillsMetadata: [
            {
              name: "basic-skill",
              description: "A basic skill",
              path: "/skills/user/basic-skill/SKILL.md",
              allowedTools: [],
            },
          ],
        },
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      // Should not have "Allowed tools:" line for skills without allowed tools
      const allowedToolsCount = (
        modifiedRequest.systemMessage.text.match(/Allowed tools:/g) || []
      ).length;
      expect(allowedToolsCount).toBe(0);
    });

    it("should append skills section to existing system prompt", () => {
      const middleware = createSkillsMiddleware({
        backend: createMockBackend({ files: {}, directories: {} }),
        sources: [],
      });

      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Original system prompt content"),
        state: { skillsMetadata: [] },
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      // Original prompt should come before skills section
      const originalIndex = modifiedRequest.systemMessage.text.indexOf(
        "Original system prompt content",
      );
      const skillsIndex =
        modifiedRequest.systemMessage.text.indexOf("Skills System");
      expect(originalIndex).toBeLessThan(skillsIndex);
    });
  });

  describe("integration", () => {
    it("should work end-to-end: load skills and inject into prompt", async () => {
      const mockBackend = createMockBackend({
        files: {
          "/skills/user/web-research/SKILL.md": VALID_SKILL_CONTENT,
          "/skills/project/code-review/SKILL.md": VALID_SKILL_CONTENT_2,
        },
        directories: {
          "/skills/user/": [{ name: "web-research", type: "directory" }],
          "/skills/project/": [{ name: "code-review", type: "directory" }],
        },
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/", "/skills/project/"],
      });

      // Step 1: Load skills
      // @ts-expect-error - typing issue in LangChain
      const stateUpdate = await middleware.beforeModel?.({});
      expect(stateUpdate?.skillsMetadata).toHaveLength(2);

      // Step 2: Inject skills into prompt
      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("You are a helpful assistant."),
        state: stateUpdate,
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      expect(modifiedRequest.systemMessage.text).toContain("web-research");
      expect(modifiedRequest.systemMessage.text).toContain("code-review");
      expect(modifiedRequest.systemMessage.text).toContain(
        "You are a helpful assistant",
      );
    });

    it("should restore skills from checkpoint and inject into prompt", async () => {
      const mockBackend = createMockBackend({
        files: {},
        directories: {},
      });

      const middleware = createSkillsMiddleware({
        backend: mockBackend,
        sources: ["/skills/user/"],
      });

      // Simulate checkpoint restore scenario
      const checkpointState = {
        skillsMetadata: [
          {
            name: "restored-skill",
            description: "Restored from checkpoint",
            path: "/skills/user/restored-skill/SKILL.md",
          },
        ],
      };

      // Step 1: beforeModel should skip reload when skillsMetadata exists
      // @ts-expect-error - typing issue in LangChain
      const result = await middleware.beforeModel?.(checkpointState);
      expect(result).toBeUndefined();

      // Step 2: wrapModelCall should use the restored skills from state
      const mockHandler = vi.fn().mockReturnValue({ response: "ok" });
      const request: any = {
        systemMessage: new SystemMessage("Base prompt"),
        state: checkpointState,
      };

      middleware.wrapModelCall!(request, mockHandler);

      const modifiedRequest = mockHandler.mock.calls[0][0];
      expect(modifiedRequest.systemMessage.text).toContain("restored-skill");
      expect(modifiedRequest.systemMessage.text).toContain(
        "Restored from checkpoint",
      );
    });
  });
});

describe("validateSkillName", () => {
  it("should accept valid ASCII lowercase names", () => {
    const result = validateSkillName("web-research", "web-research");
    expect(result.valid).toBe(true);
    expect(result.error).toBe("");
  });

  it("should accept unicode lowercase alphanumeric characters", () => {
    const result1 = validateSkillName("café", "café");
    expect(result1.valid).toBe(true);

    const result2 = validateSkillName("über-tool", "über-tool");
    expect(result2.valid).toBe(true);
  });

  it("should reject unicode uppercase characters", () => {
    const result = validateSkillName("Café", "Café");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("should reject CJK characters", () => {
    const result = validateSkillName("中文", "中文");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("should reject emoji characters", () => {
    const result = validateSkillName("tool-😀", "tool-😀");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("should reject empty name", () => {
    const result = validateSkillName("", "dir");
    expect(result.valid).toBe(false);
    expect(result.error).toBe("name is required");
  });

  it("should reject name exceeding 64 characters", () => {
    const longName = "a".repeat(65);
    const result = validateSkillName(longName, longName);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("64 characters");
  });

  it("should reject name starting with hyphen", () => {
    const result = validateSkillName("-tool", "-tool");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("should reject name ending with hyphen", () => {
    const result = validateSkillName("tool-", "tool-");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("should reject consecutive hyphens", () => {
    const result = validateSkillName("my--tool", "my--tool");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("lowercase");
  });

  it("should reject name not matching directory", () => {
    const result = validateSkillName("my-tool", "other-dir");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("must match directory name");
  });
});

describe("parseSkillMetadataFromContent", () => {
  it("should parse valid frontmatter", () => {
    const content = `---
name: test-skill
description: A test skill
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.name).toBe("test-skill");
    expect(result?.description).toBe("A test skill");
  });

  it("should reject whitespace-only description", () => {
    const content = `---
name: test-skill
description: "   "
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).toBeNull();
  });

  it("should reject whitespace-only name", () => {
    const content = `---
name: "   "
description: A test skill
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).toBeNull();
  });

  it("should handle allowed-tools as YAML list", () => {
    const content = `---
name: test-skill
description: A test skill
allowed-tools:
  - Bash
  - Read
  - Write
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.allowedTools).toEqual(["Bash", "Read", "Write"]);
  });

  it("should handle multiple consecutive spaces in allowed-tools string", () => {
    const content = `---
name: test-skill
description: A test skill
allowed-tools: Bash  Read   Write
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.allowedTools).toEqual(["Bash", "Read", "Write"]);
  });

  it("should coerce boolean license to string", () => {
    const content = `---
name: test-skill
description: A test skill
license: true
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.license).toBe("true");
  });

  it("should handle non-dict metadata gracefully", () => {
    const content = `---
name: test-skill
description: A test skill
metadata: some-text
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.metadata).toEqual({});
  });

  it("should truncate compatibility exceeding 500 chars", () => {
    const longCompat = "x".repeat(600);
    const content = `---
name: test-skill
description: A test skill
compatibility: ${longCompat}
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.compatibility).not.toBeNull();
    expect(result?.compatibility?.length).toBe(MAX_SKILL_COMPATIBILITY_LENGTH);
  });

  it("should return null for empty compatibility", () => {
    const content = `---
name: test-skill
description: A test skill
compatibility: ""
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.compatibility).toBeNull();
  });

  it("should coerce metadata values to strings", () => {
    const content = `---
name: test-skill
description: A test skill
metadata:
  count: 42
  active: true
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result?.metadata).toEqual({ count: "42", active: "true" });
  });

  it("should preserve required-ptc-tools in metadata without promoting it", () => {
    const content = `---
name: test-skill
description: A test skill
metadata:
  required-ptc-tools: task read_file write_file glob
---

Content
`;
    const result = parseSkillMetadataFromContent(
      content,
      "/skills/test-skill/SKILL.md",
      "test-skill",
    );
    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty("requiredPtcTools");
    expect(result?.metadata?.["required-ptc-tools"]).toBe(
      "task read_file write_file glob",
    );
  });
});

describe("validateMetadata", () => {
  it("should return empty dict for non-dict input", () => {
    const result = validateMetadata("not a dict", "/skills/s/SKILL.md");
    expect(result).toEqual({});
  });

  it("should return empty dict for list input", () => {
    const result = validateMetadata(["a", "b"], "/skills/s/SKILL.md");
    expect(result).toEqual({});
  });

  it("should return empty dict for null input", () => {
    const result = validateMetadata(null, "/skills/s/SKILL.md");
    expect(result).toEqual({});
  });

  it("should return empty dict for falsy input without warning", () => {
    const result = validateMetadata(undefined, "/skills/s/SKILL.md");
    expect(result).toEqual({});
  });

  it("should coerce non-string values to strings", () => {
    const result = validateMetadata(
      { count: 42, active: true },
      "/skills/s/SKILL.md",
    );
    expect(result).toEqual({ count: "42", active: "true" });
  });

  it("should pass through valid dict[str, str]", () => {
    const result = validateMetadata({ author: "acme" }, "/skills/s/SKILL.md");
    expect(result).toEqual({ author: "acme" });
  });
});

describe("formatSkillAnnotations", () => {
  it("should format both license and compatibility", () => {
    const skill: SkillMetadata = {
      name: "s",
      description: "d",
      path: "/p",
      license: "MIT",
      compatibility: "Python 3.10+",
      metadata: {},
      allowedTools: [],
    };
    expect(formatSkillAnnotations(skill)).toBe(
      "License: MIT, Compatibility: Python 3.10+",
    );
  });

  it("should format license only", () => {
    const skill: SkillMetadata = {
      name: "s",
      description: "d",
      path: "/p",
      license: "Apache-2.0",
      compatibility: null,
      metadata: {},
      allowedTools: [],
    };
    expect(formatSkillAnnotations(skill)).toBe("License: Apache-2.0");
  });

  it("should format compatibility only", () => {
    const skill: SkillMetadata = {
      name: "s",
      description: "d",
      path: "/p",
      license: null,
      compatibility: "Requires poppler",
      metadata: {},
      allowedTools: [],
    };
    expect(formatSkillAnnotations(skill)).toBe(
      "Compatibility: Requires poppler",
    );
  });

  it("should return empty string when no fields set", () => {
    const skill: SkillMetadata = {
      name: "s",
      description: "d",
      path: "/p",
      license: null,
      compatibility: null,
      metadata: {},
      allowedTools: [],
    };
    expect(formatSkillAnnotations(skill)).toBe("");
  });
});

describe("formatSkillsList with annotations", () => {
  it("should include both license and compatibility in annotations", () => {
    const skills: SkillMetadata[] = [
      {
        name: "my-skill",
        description: "Does things",
        path: "/skills/my-skill/SKILL.md",
        license: "Apache-2.0",
        compatibility: "Requires poppler",
        metadata: {},
        allowedTools: [],
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).toContain(
      "(License: Apache-2.0, Compatibility: Requires poppler)",
    );
  });

  it("should include license-only annotation", () => {
    const skills: SkillMetadata[] = [
      {
        name: "licensed-skill",
        description: "A licensed skill",
        path: "/skills/licensed-skill/SKILL.md",
        license: "MIT",
        compatibility: null,
        metadata: {},
        allowedTools: [],
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).toContain("(License: MIT)");
    expect(result).not.toContain("Compatibility");
  });

  it("should include compatibility-only annotation", () => {
    const skills: SkillMetadata[] = [
      {
        name: "compat-skill",
        description: "A compatible skill",
        path: "/skills/compat-skill/SKILL.md",
        license: null,
        compatibility: "Python 3.10+",
        metadata: {},
        allowedTools: [],
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).toContain("(Compatibility: Python 3.10+)");
    expect(result).not.toContain("License");
  });

  it("should not include annotations when no optional fields set", () => {
    const skills: SkillMetadata[] = [
      {
        name: "plain-skill",
        description: "A plain skill",
        path: "/skills/plain-skill/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
        allowedTools: [],
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).toContain("- **plain-skill**: A plain skill\n");
    expect(result).not.toContain("License");
    expect(result).not.toContain("Compatibility");
  });
});

describe("formatSkillsList module import hint", () => {
  it("includes the import hint for a skill with module set", () => {
    const skills: SkillMetadata[] = [
      {
        name: "pdf-extract",
        description: "Extracts text from PDFs",
        path: "/skills/pdf-extract/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
        module: "index.ts",
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).toContain(
      '  → Import: `await import("@/skills/pdf-extract")`',
    );
  });

  it("omits the import hint for a skill without module", () => {
    const skills: SkillMetadata[] = [
      {
        name: "prose-skill",
        description: "Prose only",
        path: "/skills/prose-skill/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).not.toContain("Import:");
    expect(result).not.toContain("@/skills/");
  });

  it("import hint appears after the read line", () => {
    const skills: SkillMetadata[] = [
      {
        name: "my-skill",
        description: "Does things",
        path: "/skills/my-skill/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
        module: "index.ts",
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    const readIdx = result.indexOf("→ Read");
    const importIdx = result.indexOf("→ Import:");
    expect(readIdx).toBeGreaterThan(-1);
    expect(importIdx).toBeGreaterThan(readIdx);
  });

  it("import hint appears after allowed tools line when both are present", () => {
    const skills: SkillMetadata[] = [
      {
        name: "rich-skill",
        description: "Has tools and a module",
        path: "/skills/rich-skill/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
        allowedTools: ["read_file"],
        module: "index.ts",
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    const toolsIdx = result.indexOf("→ Allowed tools:");
    const importIdx = result.indexOf("→ Import:");
    expect(toolsIdx).toBeGreaterThan(-1);
    expect(importIdx).toBeGreaterThan(toolsIdx);
  });

  it("only the skill with module gets the import hint when mixed", () => {
    const skills: SkillMetadata[] = [
      {
        name: "with-module",
        description: "Has a module",
        path: "/skills/with-module/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
        module: "index.ts",
      },
      {
        name: "prose-only",
        description: "No module",
        path: "/skills/prose-only/SKILL.md",
        license: null,
        compatibility: null,
        metadata: {},
      },
    ];

    const result = formatSkillsList(skills, ["/skills/"]);
    expect(result).toContain('`await import("@/skills/with-module")`');
    expect(result).not.toContain("@/skills/prose-only");
  });
});

describe("validateModulePath", () => {
  describe("absent / empty values", () => {
    it("returns undefined for null", () => {
      expect(validateModulePath(null)).toBeUndefined();
    });

    it("returns undefined for undefined", () => {
      expect(validateModulePath(undefined)).toBeUndefined();
    });

    it("returns undefined for empty string", () => {
      expect(validateModulePath("")).toBeUndefined();
    });

    it("returns undefined for whitespace-only string", () => {
      expect(validateModulePath("   ")).toBeUndefined();
    });
  });

  describe("non-string values", () => {
    it("returns undefined for number", () => {
      expect(validateModulePath(42)).toBeUndefined();
    });

    it("returns undefined for boolean", () => {
      expect(validateModulePath(true)).toBeUndefined();
    });

    it("returns undefined for object", () => {
      expect(validateModulePath({ path: "index.ts" })).toBeUndefined();
    });

    it("returns undefined for array", () => {
      expect(validateModulePath(["index.ts"])).toBeUndefined();
    });
  });

  describe("valid paths", () => {
    it("returns 'index.ts' for 'index.ts'", () => {
      expect(validateModulePath("index.ts")).toBe("index.ts");
    });

    it("strips leading ./ from './entry.ts'", () => {
      expect(validateModulePath("./entry.ts")).toBe("entry.ts");
    });

    it("strips leading ./ from './lib/util.js'", () => {
      expect(validateModulePath("./lib/util.js")).toBe("lib/util.js");
    });

    it("passes through a path without ./ prefix", () => {
      expect(validateModulePath("lib/entry.js")).toBe("lib/entry.js");
    });

    it("accepts .mjs extension", () => {
      expect(validateModulePath("index.mjs")).toBe("index.mjs");
    });

    it("accepts .cjs extension", () => {
      expect(validateModulePath("index.cjs")).toBe("index.cjs");
    });

    it("accepts .jsx extension", () => {
      expect(validateModulePath("ui.jsx")).toBe("ui.jsx");
    });

    it("accepts .tsx extension", () => {
      expect(validateModulePath("component.tsx")).toBe("component.tsx");
    });

    it("accepts .mts extension", () => {
      expect(validateModulePath("index.mts")).toBe("index.mts");
    });

    it("accepts .cts extension", () => {
      expect(validateModulePath("index.cts")).toBe("index.cts");
    });

    it("trims surrounding whitespace before validating", () => {
      expect(validateModulePath("  index.ts  ")).toBe("index.ts");
    });
  });

  describe("absolute paths", () => {
    it("returns undefined for '/foo.ts'", () => {
      expect(validateModulePath("/foo.ts")).toBeUndefined();
    });

    it("returns undefined for '/absolute/path/index.ts'", () => {
      expect(validateModulePath("/absolute/path/index.ts")).toBeUndefined();
    });

    it("returns undefined for './' that normalizes to an absolute after stripping", () => {
      expect(validateModulePath("/./index.ts")).toBeUndefined();
    });
  });

  describe("path traversal", () => {
    it("returns undefined for '..'", () => {
      expect(validateModulePath("..")).toBeUndefined();
    });

    it("returns undefined for '../foo.ts'", () => {
      expect(validateModulePath("../foo.ts")).toBeUndefined();
    });

    it("returns undefined for 'lib/../foo.ts'", () => {
      expect(validateModulePath("lib/../foo.ts")).toBeUndefined();
    });

    it("returns undefined for 'a/b/../../foo.ts'", () => {
      expect(validateModulePath("a/b/../../foo.ts")).toBeUndefined();
    });

    it("returns undefined for 'foo/..' (trailing traversal without extension)", () => {
      expect(validateModulePath("foo/..")).toBeUndefined();
    });

    it("returns undefined for './../../escape.ts'", () => {
      expect(validateModulePath("./../../escape.ts")).toBeUndefined();
    });
  });

  describe("bad extensions", () => {
    it("returns undefined for '.json'", () => {
      expect(validateModulePath("data.json")).toBeUndefined();
    });

    it("returns undefined for '.md'", () => {
      expect(validateModulePath("README.md")).toBeUndefined();
    });

    it("returns undefined for no extension", () => {
      expect(validateModulePath("index")).toBeUndefined();
    });

    it("returns undefined for '.py'", () => {
      expect(validateModulePath("script.py")).toBeUndefined();
    });

    it("returns undefined for '.d.ts' (type declaration only)", () => {
      expect(validateModulePath("index.d.ts")).toBeUndefined();
    });
  });
});

describe("parseSkillMetadataFromContent module field", () => {
  function makeContent(extra = ""): string {
    return `---\nname: my-skill\ndescription: A skill\n${extra}---\n\nContent\n`;
  }

  it("sets module when a valid path is provided", () => {
    const result = parseSkillMetadataFromContent(
      makeContent("module: index.ts\n"),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBe("index.ts");
  });

  it("strips leading ./ from module path", () => {
    const result = parseSkillMetadataFromContent(
      makeContent("module: ./src/entry.ts\n"),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBe("src/entry.ts");
  });

  it("sets module to undefined when module key is absent", () => {
    const result = parseSkillMetadataFromContent(
      makeContent(),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBeUndefined();
  });

  it("sets module to undefined for a non-string value", () => {
    const result = parseSkillMetadataFromContent(
      makeContent("module: 42\n"),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBeUndefined();
  });

  it("sets module to undefined for an unsupported extension", () => {
    const result = parseSkillMetadataFromContent(
      makeContent("module: index.py\n"),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBeUndefined();
  });

  it("sets module to undefined for a traversal path", () => {
    const result = parseSkillMetadataFromContent(
      makeContent("module: ../escape.ts\n"),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBeUndefined();
  });

  it("sets module to undefined for an empty string", () => {
    const result = parseSkillMetadataFromContent(
      makeContent('module: ""\n'),
      "/skills/my-skill/SKILL.md",
      "my-skill",
    );
    expect(result?.module).toBeUndefined();
  });
});

/**
 * StateBackend integration tests.
 *
 * These tests verify that skills are properly loaded from state.files and
 * injected into the system prompt when using createDeepAgent with StateBackend.
 */
describe("StateBackend integration with createDeepAgent", () => {
  const VALID_SKILL_MD = `---
name: test-skill
description: A test skill for StateBackend integration
---

# Test Skill

Instructions for the test skill.
`;

  const ANOTHER_SKILL_MD = `---
name: another-skill
description: Another test skill
---

# Another Skill
`;

  it("should load skills from state.files and inject into system prompt", async () => {
    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      skills: ["/skills/"],
      checkpointer,
    });

    await agent.invoke(
      {
        messages: [new HumanMessage("What skills are available?")],
        files: {
          "/skills/test-skill/SKILL.md": createFileData(VALID_SKILL_MD),
        },
      } as any,
      { configurable: { thread_id: `test-${Date.now()}` }, recursionLimit: 50 },
    );

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    // Verify skill was injected into system prompt
    expect(systemPrompt).toContain("test-skill");
    expect(systemPrompt).toContain("A test skill for StateBackend integration");
    expect(systemPrompt).toContain("/skills/test-skill/SKILL.md");
    invokeSpy.mockRestore();
  });

  it("should load multiple skills from state.files", async () => {
    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      skills: ["/skills/"],
      checkpointer,
    });

    await agent.invoke(
      {
        messages: [new HumanMessage("List all skills")],
        files: {
          "/skills/test-skill/SKILL.md": createFileData(VALID_SKILL_MD),
          "/skills/another-skill/SKILL.md": createFileData(ANOTHER_SKILL_MD),
        },
      } as any,
      {
        configurable: { thread_id: `test-multi-${Date.now()}` },
        recursionLimit: 50,
      },
    );

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    // Verify both skills were injected
    expect(systemPrompt).toContain("test-skill");
    expect(systemPrompt).toContain("another-skill");
    expect(systemPrompt).toContain("A test skill for StateBackend integration");
    expect(systemPrompt).toContain("Another test skill");
    invokeSpy.mockRestore();
  });

  it("should show no skills message when state.files is empty", async () => {
    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      skills: ["/skills/"],
      checkpointer,
    });

    await agent.invoke(
      {
        messages: [new HumanMessage("Hello")],
        files: {},
      } as any,
      {
        configurable: { thread_id: `test-empty-${Date.now()}` },
        recursionLimit: 50,
      },
    );

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    // Verify "no skills" message appears
    expect(systemPrompt).toContain("No skills available yet");
    expect(systemPrompt).toContain("/skills/");
    invokeSpy.mockRestore();
  });

  it("should load skills from multiple sources via StateBackend", async () => {
    const userSkillMd = `---
name: user-skill
description: User-level skill for personal workflows
---
# User Skill`;

    const projectSkillMd = `---
name: project-skill
description: Project-level skill for team collaboration
---
# Project Skill`;

    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      skills: ["/skills/user/", "/skills/project/"],
      checkpointer,
    });

    await agent.invoke(
      {
        messages: [new HumanMessage("List skills")],
        files: {
          "/skills/user/user-skill/SKILL.md": createFileData(userSkillMd),
          "/skills/project/project-skill/SKILL.md":
            createFileData(projectSkillMd),
        },
      } as any,
      {
        configurable: { thread_id: `test-sources-${Date.now()}` },
        recursionLimit: 50,
      },
    );

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    // Verify both sources' skills are present
    expect(systemPrompt).toContain("user-skill");
    expect(systemPrompt).toContain("project-skill");
    expect(systemPrompt).toContain("User-level skill");
    expect(systemPrompt).toContain("Project-level skill");
    invokeSpy.mockRestore();
  });

  it("should include skill paths for progressive disclosure", async () => {
    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      skills: ["/skills/"],
      checkpointer,
    });

    await agent.invoke(
      {
        messages: [new HumanMessage("What skills?")],
        files: {
          "/skills/test-skill/SKILL.md": createFileData(VALID_SKILL_MD),
        },
      } as any,
      {
        configurable: { thread_id: `test-paths-${Date.now()}` },
        recursionLimit: 50,
      },
    );

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    // Verify the full path is included for progressive disclosure
    expect(systemPrompt).toContain("/skills/test-skill/SKILL.md");
    // Verify progressive disclosure instructions are present
    expect(systemPrompt).toContain("Progressive Disclosure");
    invokeSpy.mockRestore();
  });

  it("should load a skill when source is a direct skill path (StateBackend)", async () => {
    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      // Direct skill path: source points at the skill directory itself
      skills: ["/skills/test-skill/"],
      checkpointer,
    });

    await agent.invoke(
      {
        messages: [new HumanMessage("What skills are available?")],
        files: {
          "/skills/test-skill/SKILL.md": createFileData(VALID_SKILL_MD),
        },
      } as any,
      {
        configurable: { thread_id: `test-direct-${Date.now()}` },
        recursionLimit: 50,
      },
    );

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    expect(systemPrompt).toContain("test-skill");
    expect(systemPrompt).toContain("A test skill for StateBackend integration");
    expect(systemPrompt).toContain("/skills/test-skill/SKILL.md");
    invokeSpy.mockRestore();
  });

  it("should handle empty skills directory gracefully", async () => {
    const invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
    const model = new FakeListChatModel({ responses: ["Done"] });

    const checkpointer = new MemorySaver();
    const agent = createDeepAgent({
      model: model as any,
      skills: ["/skills/empty/"],
      checkpointer,
    });

    // Should not throw even when no skills exist (empty files)
    await expect(
      agent.invoke(
        {
          messages: [new HumanMessage("Hello")],
          files: {},
        } as any,
        {
          configurable: { thread_id: `test-empty-graceful-${Date.now()}` },
          recursionLimit: 50,
        },
      ),
    ).resolves.toBeDefined();

    expect(invokeSpy).toHaveBeenCalled();
    const systemPrompt = getSystemPromptFromSpy(invokeSpy);

    // Should still have a system prompt with the "no skills" message
    expect(systemPrompt).toContain("No skills available yet");
    invokeSpy.mockRestore();
  });
});

/**
 * Integration tests for StoreBackend with createDeepAgent.
 *
 * StoreBackend derives its namespace from the runnable config, so one agent
 * instance can serve callers whose files live in different namespaces.
 */
describe("StoreBackend integration with createDeepAgent", () => {
  it("should load skills from the namespace resolved for each invocation", async () => {
    const store = new InMemoryStore();
    await putSkill(store, ["ns-a", "skills"], "alpha");
    await putSkill(store, ["ns-b", "skills"], "beta");

    const agent = createDeepAgent({
      model: new FakeListChatModel({ responses: ["ok", "ok"] }),
      backend: new StoreBackend({
        store,
        namespace: ({ config }) => [
          (config?.configurable?.namespace as string) ?? "unknown",
          "skills",
        ],
      }),
      skills: ["/skills/"],
      store,
    });

    const hello = { messages: [new HumanMessage("hi")] };
    const resultA = await agent.invoke(hello, {
      configurable: { namespace: "ns-a" },
    });
    const resultB = await agent.invoke(hello, {
      configurable: { namespace: "ns-b" },
    });

    expect(skillNames(resultA)).toEqual(["alpha"]);
    expect(skillNames(resultB)).toEqual(["beta"]);
  });
});

/**
 * Reload tests for createDeepAgent with a checkpointer.
 */
describe("Reloading skills with createDeepAgent", () => {
  const namespace = ["skills"];
  let invokeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    invokeSpy = vi.spyOn(FakeListChatModel.prototype, "invoke");
  });

  afterEach(() => {
    invokeSpy.mockRestore();
  });

  /**
   * Runs two turns on a new thread and replaces `old-skill` with `new-skill`
   * in the store between them, so the thread's stored skills are stale.
   */
  async function createThreadWithStaleSkills(threadId: string) {
    const store = new InMemoryStore();
    await putSkill(store, namespace, "old-skill");
    const backend = new StoreBackend({ store, namespace });
    const agent = createDeepAgent({
      model: new FakeListChatModel({ responses: ["ok"] }),
      backend,
      middleware: [createSkillsMiddleware({ backend, sources: ["/skills/"] })],
      store,
      checkpointer: new MemorySaver(),
    });
    const config = { configurable: { thread_id: threadId } };

    await agent.invoke({ messages: [new HumanMessage("turn 1")] }, config);
    expect(getSystemPromptFromSpy(invokeSpy)).toContain("old-skill");

    await store.delete(namespace, "/skills/old-skill/SKILL.md");
    await putSkill(store, namespace, "new-skill");

    await agent.invoke({ messages: [new HumanMessage("turn 2")] }, config);
    expect(getSystemPromptFromSpy(invokeSpy)).toContain("old-skill");
    expect(getSystemPromptFromSpy(invokeSpy)).not.toContain("new-skill");

    return { agent, config };
  }

  it("should reload skills on the next run after updateState sets skillsMetadata to null", async () => {
    const { agent, config } = await createThreadWithStaleSkills(
      "reload-via-update-state",
    );

    await agent.updateState(config, { skillsMetadata: null });
    const result = await agent.invoke(
      { messages: [new HumanMessage("turn 3")] },
      config,
    );

    const systemPrompt = getSystemPromptFromSpy(invokeSpy);
    expect(systemPrompt).toContain("new-skill");
    expect(systemPrompt).not.toContain("old-skill");
    expect(result.messages.map((message) => message.text)).toContain("turn 1");
  });

  it("should reload skills when the next run's input sets skillsMetadata to null", async () => {
    const { agent, config } =
      await createThreadWithStaleSkills("reload-via-input");

    const result = await agent.invoke(
      { messages: [new HumanMessage("turn 3")], skillsMetadata: null },
      config,
    );

    const systemPrompt = getSystemPromptFromSpy(invokeSpy);
    expect(systemPrompt).toContain("new-skill");
    expect(systemPrompt).not.toContain("old-skill");
    expect(result.messages.map((message) => message.text)).toContain("turn 1");
  });

  it("should reload skills on the next model call when a middleware nulls skillsMetadata mid-run", async () => {
    const store = new InMemoryStore();
    await putSkill(store, namespace, "old-skill");
    const backend = new StoreBackend({ store, namespace });

    // Nulls `skillsMetadata` whenever the model just asked for a tool, so a
    // skill the tool wrote is picked up by the next model call of the same
    // run. Loading in `beforeModel` is what makes this reachable: under
    // `beforeAgent` the reload could not be served until the next run.
    const invalidateAfterToolCalls = createMiddleware({
      name: "InvalidateSkillsAfterToolCalls",
      stateSchema: new StateSchema({ skillsMetadata: skillsMetadataValue }),
      afterModel: (state) => {
        const lastMessage = state.messages[state.messages.length - 1];
        const calledTools =
          AIMessage.isInstance(lastMessage) &&
          (lastMessage.tool_calls?.length ?? 0) > 0;
        return calledTools ? { skillsMetadata: null } : undefined;
      },
    });

    const agent = createDeepAgent({
      model: new FakeListChatModel({
        responses: [
          // Turn 1: write a second skill into the backend the sources cover.
          new AIMessage({
            content: "",
            tool_calls: [
              {
                id: "call_write_new_skill",
                name: "write_file",
                args: {
                  file_path: "/skills/new-skill/SKILL.md",
                  content: skillMd("new-skill"),
                },
              },
            ],
          }) as unknown as string,
          // Turn 2: no tool calls, so the run ends here.
          "wrote it",
        ],
      }),
      backend,
      middleware: [
        createSkillsMiddleware({ backend, sources: ["/skills/"] }),
        invalidateAfterToolCalls,
      ],
      store,
      checkpointer: new MemorySaver(),
    });

    await agent.invoke(
      { messages: [new HumanMessage("add a skill")] },
      { configurable: { thread_id: "reload-mid-run" } },
    );

    const [firstPrompt, secondPrompt] = getSystemPromptsFromSpy(invokeSpy);
    expect(firstPrompt).toContain("old-skill");
    expect(firstPrompt).not.toContain("new-skill");
    expect(secondPrompt).toContain("old-skill");
    expect(secondPrompt).toContain("new-skill");
  });
});
