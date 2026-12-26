import { describe, it, expect } from "vitest";
import { CompositeBackend, createFilesystemMiddleware } from "deepagents";
import type { BackendProtocolV2, FilesystemPermission } from "deepagents";
import { VfsBackend } from "./backend.js";

const SECRET = "TOKEN=Kq7vR2mXw9pLz4Tn";

function tools(
  backend: BackendProtocolV2,
  permissions: FilesystemPermission[],
) {
  const middleware = createFilesystemMiddleware({ backend, permissions });
  return (name: string) => {
    const tool = middleware.tools!.find(
      (t: { name: string }) => t.name === name,
    );
    if (!tool) throw new Error(`Tool "${name}" not found`);
    return tool as unknown as { invoke: (input: object) => Promise<unknown> };
  };
}

const text = (result: unknown): string =>
  typeof result === "string" ? result : JSON.stringify(result);

describe("read deny rules apply to VfsBackend results", () => {
  const denySecrets: FilesystemPermission[] = [
    { operations: ["read"], paths: ["/secrets/**"], mode: "deny" },
  ];

  async function createBackend() {
    return VfsBackend.create({
      initialFiles: {
        "/secrets/key.txt": `${SECRET}\n`,
        "/pub/notes.txt": "Release notes.\n",
      },
    });
  }

  it("grep with an empty pattern does not return denied file contents", async () => {
    const tool = tools(await createBackend(), denySecrets);
    const result = text(await tool("grep").invoke({ pattern: "", path: "/" }));

    expect(result).toContain("/pub/notes.txt");
    expect(result).not.toContain("key.txt");
    expect(result).not.toContain(SECRET);
  });

  it("glob does not list denied files", async () => {
    const tool = tools(await createBackend(), denySecrets);
    const result = text(
      await tool("glob").invoke({ pattern: "**/*", path: "/" }),
    );

    expect(result).toContain("/pub/notes.txt");
    expect(result).not.toContain("key.txt");
  });

  it("ls does not list denied files", async () => {
    const tool = tools(await createBackend(), denySecrets);
    const result = text(await tool("ls").invoke({ path: "/secrets" }));

    expect(result).not.toContain("key.txt");
  });

  it("read_file is still denied", async () => {
    const tool = tools(await createBackend(), denySecrets);
    const result = text(
      await tool("read_file").invoke({ file_path: "/secrets/key.txt" }),
    );

    expect(result).toMatch(/permission denied/i);
    expect(result).not.toContain(SECRET);
  });

  it("the internal /workspace directory is not a second name for denied files", async () => {
    const backend = await createBackend();
    const tool = tools(backend, [
      { operations: ["read", "write"], paths: ["/secrets/**"], mode: "deny" },
    ]);

    const read = text(
      await tool("read_file").invoke({
        file_path: "/workspace/secrets/key.txt",
      }),
    );
    expect(read).not.toContain(SECRET);

    await tool("write_file").invoke({
      file_path: "/workspace/secrets/new.txt",
      content: "x",
    });
    expect((await backend.read("/secrets/new.txt")).error).toBeDefined();
  });

  it("route-scoped rules apply when VfsBackend is mounted in a CompositeBackend", async () => {
    const routed = await VfsBackend.create({
      initialFiles: {
        "/.env": `${SECRET}\n`,
        "/secrets/key.pem": `${SECRET}\n`,
      },
    });
    const fallback = await VfsBackend.create({
      initialFiles: { "/pub/notes.txt": "Release notes.\n" },
    });
    const tool = tools(new CompositeBackend(fallback, { "/vfs/": routed }), [
      { operations: ["read"], paths: ["/vfs/**"], mode: "deny" },
    ]);

    const grep = text(await tool("grep").invoke({ pattern: "", path: "/" }));
    expect(grep).toContain("/pub/notes.txt");
    expect(grep).not.toContain(SECRET);
    expect(grep).not.toContain("/vfs.env");
    expect(grep).not.toContain("/vfssecrets");

    const glob = text(
      await tool("glob").invoke({ pattern: "**/*", path: "/" }),
    );
    expect(glob).not.toContain(".env");
    expect(glob).not.toContain("key.pem");
  });
});
