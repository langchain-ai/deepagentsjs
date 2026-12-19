import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tool } from "langchain";
import { z } from "zod/v4";
import { ReplSession } from "./session.js";

const TIMEOUT = 5000;
let nextId = 0;

function uniqueThreadId() {
  return `test-${++nextId}-${Date.now()}`;
}

function createInMemoryFileTools() {
  const store = new Map<string, string>();
  const readTool = tool(
    async (input: { path: string }) => {
      const content = store.get(input.path);
      if (content === undefined) {
        throw new Error(`ENOENT: no such file or directory '${input.path}'`);
      }
      return content;
    },
    {
      name: "read_file",
      description: "Read a file",
      schema: z.object({ path: z.string() }),
    },
  );
  const writeTool = tool(
    async (input: { path: string; content: string }) => {
      store.set(input.path, input.content);
      return "ok";
    },
    {
      name: "write_file",
      description: "Write a file",
      schema: z.object({ path: z.string(), content: z.string() }),
    },
  );
  return { readTool, writeTool, store };
}

describe("REPL Engine", () => {
  let session: ReplSession;

  beforeEach(() => {
    ReplSession.clearCache();
  });

  afterEach(() => {
    if (session) session.dispose();
  });

  describe("basic evaluation", () => {
    it("should evaluate simple expressions", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("1 + 2", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe(3);
    });

    it("should return strings", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval('"hello"', TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe("hello");
    });

    it("should return objects", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval('({ a: 1, b: "two" })', TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toEqual({ a: 1, b: "two" });
    });

    it("should return arrays", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("[1, 2, 3]", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toEqual([1, 2, 3]);
    });
  });

  describe("state persistence", () => {
    it("should persist variables across evaluations", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      await session.eval("var counter = 0", TIMEOUT);
      await session.eval("counter++", TIMEOUT);
      await session.eval("counter++", TIMEOUT);
      const result = await session.eval("counter", TIMEOUT);
      expect(result.value).toBe(2);
    });

    it("should persist functions", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      await session.eval("function double(x) { return x * 2; }", TIMEOUT);
      const result = await session.eval("double(21)", TIMEOUT);
      expect(result.value).toBe(42);
    });

    it("should reference prior cell data by variable name instead of re-embedding", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());

      // Cell 1: store a dataset (mimics Promise.all result)
      await session.eval(
        `const cities = [
          { city: "Tokyo", population: 13960000, area_sq_km: 2194 },
          { city: "Seoul", population: 9776000, area_sq_km: 605 },
          { city: "London", population: 8982000, area_sq_km: 1572 }
        ]`,
        TIMEOUT,
      );

      // Cell 2: reference `cities` by name — not re-embedded as a literal
      const result = await session.eval(
        "const densities = cities.map(c => ({ city: c.city, density: Math.round(c.population / c.area_sq_km) }))\ndensities",
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toEqual([
        { city: "Tokyo", density: Math.round(13960000 / 2194) },
        { city: "Seoul", density: Math.round(9776000 / 605) },
        { city: "London", density: Math.round(8982000 / 1572) },
      ]);
    });

    it("should persist closures", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      await session.eval(
        "var makeCounter = function() { var n = 0; return function() { return n++; }; }",
        TIMEOUT,
      );
      await session.eval("var c = makeCounter()", TIMEOUT);
      await session.eval("c()", TIMEOUT);
      await session.eval("c()", TIMEOUT);
      const result = await session.eval("c()", TIMEOUT);
      expect(result.value).toBe(2);
    });
  });

  describe("console output", () => {
    it("should capture console.log", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval('console.log("hello"); 42', TIMEOUT);
      expect(result.logs).toEqual(["hello"]);
      expect(result.value).toBe(42);
    });

    it("should label console.warn and console.error", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval(
        'console.warn("w"); console.error("e")',
        TIMEOUT,
      );
      expect(result.logs).toContain("[warn] w");
      expect(result.logs).toContain("[error] e");
    });

    it("should clear logs between evaluations", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      await session.eval('console.log("first")', TIMEOUT);
      const result = await session.eval('console.log("second")', TIMEOUT);
      expect(result.logs).toEqual(["second"]);
    });
  });

  describe("semicolons in expressions", () => {
    it("should execute code with trailing semicolons on the last expression", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("const x = 42;\nx;", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe(42);
    });

    it("should handle console.log with trailing semicolon", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval('console.log("hi");', TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.logs).toEqual(["hi"]);
    });

    it("should handle multi-statement code where all lines have semicolons", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval(
        "const a = 1;\nconst b = 2;\na + b;",
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(3);
    });
  });

  describe("TypeScript in initializers", () => {
    it("should execute 'as' expressions in variable initializers", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval(
        "const data = JSON.parse('{\"n\":42}') as { n: number }\ndata.n",
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(42);
    });

    it("should execute typed arrow functions in initializers", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval(
        "const fn = (x: number): number => x * 2\nfn(21)",
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(42);
    });

    it("should execute non-null assertions in initializers", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval(
        "const obj = { a: 1 } as { a: number } | null\nconst val = obj!\nval.a",
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(1);
    });
  });

  describe("error handling", () => {
    it("should report syntax errors", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("function(", TIMEOUT);
      expect(result.ok).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should report runtime errors", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("undefinedVar.prop", TIMEOUT);
      expect(result.ok).toBe(false);
    });

    it("should preserve state after errors", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      await session.eval("var x = 42", TIMEOUT);
      await session.eval('throw new Error("oops")', TIMEOUT);
      const result = await session.eval("x", TIMEOUT);
      expect(result.value).toBe(42);
    });
  });

  describe("console buffer", () => {
    it("caps output at maxResultChars and reports dropped chars", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        maxResultChars: 10,
      });
      const result = await session.eval(
        'console.log("hello world this is too long")',
        TIMEOUT,
      );
      expect(result.logsDroppedChars).toBeGreaterThan(0);
      expect(result.logs.join("\n").length).toBeLessThanOrEqual(10);
    });

    it("preserves early output when overflow occurs", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        maxResultChars: 5,
      });
      const result = await session.eval('console.log("abcdefghij")', TIMEOUT);
      expect(result.logs.join("")).toMatch(/^abcde/);
      expect(result.logsDroppedChars).toBeGreaterThan(0);
    });

    it("resets truncation state between evaluations", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        maxResultChars: 10,
      });
      await session.eval(
        'console.log("overflow: this is way too long")',
        TIMEOUT,
      );
      const result = await session.eval('console.log("hi")', TIMEOUT);
      expect(result.logsDroppedChars).toBe(0);
      expect(result.logs.join("")).toContain("hi");
    });

    it("drops everything with a zero-char budget", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        maxResultChars: 0,
      });
      const result = await session.eval('console.log("anything")', TIMEOUT);
      expect(result.logs).toHaveLength(0);
      expect(result.logsDroppedChars).toBeGreaterThan(0);
    });
  });

  describe("execution limits", () => {
    it("should timeout on infinite loops", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("while(true) {}", 200);
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("interrupted");
    });

    function slowTool(name: string, ms: number) {
      return tool(
        async () => {
          await new Promise((r) => setTimeout(r, ms));
          return `${name} done`;
        },
        { name, description: name, schema: z.object({}) },
      );
    }

    it("should not count time spent awaiting a tool", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [slowTool("slow_read", 500)],
      });
      const result = await session.eval("await tools.slowRead({})", 200);
      expect(result.ok).toBe(true);
      expect(result.value).toBe("slow_read done");
    });

    it("should not count time spent awaiting tools in sequence", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [slowTool("slow_read", 300), slowTool("slow_save", 300)],
      });
      const result = await session.eval(
        "await tools.slowRead({}); await tools.slowSave({})",
        200,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("slow_save done");
    });

    it("should still interrupt a loop that runs after a tool call", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [slowTool("slow_read", 50)],
      });
      const result = await session.eval(
        "await tools.slowRead({}); while (true) {}",
        200,
      );
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("interrupted");
    });

    it("should keep tools working after disposing a session whose job was interrupted", async () => {
      const interrupted = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [slowTool("slow_read", 50)],
      });
      await interrupted.eval("await tools.slowRead({}); while (true) {}", 200);
      interrupted.dispose();

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [slowTool("echo", 0)],
      });
      const result = await session.eval("await tools.echo({})", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe("echo done");
    });

    it.each([
      ["a result's toJSON", "({ toJSON() { while (true) {} } })"],
      [
        "a thrown object's getter",
        "throw { get message() { while (true) {} } }",
      ],
      [
        "an awaited result's toJSON",
        "await null; ({ toJSON() { while (true) {} } })",
      ],
    ])("should interrupt a loop in %s", async (_name, code) => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval(code, 200);
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("interrupted");
    });

    it("should report a loop of awaits as a timeout", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("while (true) await null", 200);
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("interrupted");
    });

    it("should fail fast on a promise nothing can settle", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const startedAt = Date.now();
      const result = await session.eval("await new Promise(() => {})", 5000);
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("never settles");
      expect(Date.now() - startedAt).toBeLessThan(1000);
    });
  });

  describe("host calls are scoped to their eval", () => {
    function trackedTool(name: string, ms: number, finished: string[]) {
      return tool(
        async () => {
          await new Promise((r) => setTimeout(r, ms));
          finished.push(name);
          return `${name} done`;
        },
        { name, description: name, schema: z.object({}) },
      );
    }

    it("should wait for a call the eval did not await", async () => {
      const finished: string[] = [];
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 100, finished)],
      });
      const result = await session.eval(
        'tools.slowRead({}); "returned"',
        TIMEOUT,
      );
      expect(result).toMatchObject({ ok: true, value: "returned" });
      expect(finished).toEqual(["slow_read"]);
    });

    it("should not charge the wait for an un-awaited call to the budget", async () => {
      const finished: string[] = [];
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 300, finished)],
      });
      const result = await session.eval('tools.slowRead({}); "returned"', 200);
      expect(result).toMatchObject({ ok: true, value: "returned" });
      expect(finished).toEqual(["slow_read"]);
    });

    it("should let a later eval await a promise an earlier eval started", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 100, [])],
      });
      await session.eval("globalThis.p = tools.slowRead({})", TIMEOUT);
      const result = await session.eval("await p", TIMEOUT);
      expect(result).toMatchObject({ ok: true, value: "slow_read done" });
    });

    it("should not keep a later eval waiting on a call an interrupted eval left running", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 1000, [])],
      });
      const interrupted = await session.eval(
        "tools.slowRead({}); while (true) {}",
        200,
      );
      expect(interrupted.error?.message).toContain("interrupted");

      const startedAt = Date.now();
      const result = await session.eval("await new Promise(() => {})", 5000);
      expect(result.error?.message).toContain("never settles");
      expect(Date.now() - startedAt).toBeLessThan(200);
    });

    it("should not run a detached call's continuation in a later eval", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [
          trackedTool("slow_read", 50, []),
          trackedTool("other", 150, []),
        ],
      });
      await session.eval(
        "tools.slowRead({}).then(() => { while (true) {} }); throw new Error('stop')",
        200,
      );
      const result = await session.eval("await tools.other({})", 200);
      expect(result).toMatchObject({ ok: true, value: "other done" });
    });

    it("should time out when code resumed by an un-awaited call runs away", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 50, [])],
      });
      const result = await session.eval(
        'tools.slowRead({}).then(() => { while (true) {} }); "ok"',
        200,
      );
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("interrupted");
    });

    it("should run concurrent evals on one session one at a time", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 300, [])],
      });
      await session.eval("1", TIMEOUT);
      const [awaiting, throwing] = await Promise.all([
        session.eval("await tools.slowRead({})", TIMEOUT),
        session.eval("throw new Error('stop')", TIMEOUT),
      ]);
      expect(awaiting).toMatchObject({ ok: true, value: "slow_read done" });
      expect(throwing.ok).toBe(false);
      expect(throwing.error?.message).toBe("stop");
    });

    it("should end an eval cleanly when its session is disposed mid-eval", async () => {
      const disposedMidEval = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 300, [])],
      });
      const pending = disposedMidEval.eval("await tools.slowRead({})", TIMEOUT);
      await new Promise((r) => setTimeout(r, 50));
      disposedMidEval.dispose();
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("disposed");
      await new Promise((r) => setTimeout(r, 350));

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("echo", 0, [])],
      });
      const after = await session.eval("await tools.echo({})", TIMEOUT);
      expect(after).toMatchObject({ ok: true, value: "echo done" });
    });

    it("should not start an eval queued before the session was disposed", async () => {
      const disposedMidEval = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 300, [])],
      });
      const running = disposedMidEval.eval("await tools.slowRead({})", TIMEOUT);
      const queued = disposedMidEval.eval("1", TIMEOUT);
      await new Promise((r) => setTimeout(r, 50));
      disposedMidEval.dispose();
      expect((await running).error?.message).toContain("disposed");
      expect((await queued).error?.message).toBe(
        "Session disposed before the eval started",
      );
      await new Promise((r) => setTimeout(r, 350));
    });

    it("should queue a sibling eval behind one awaiting task()", async () => {
      const dispatch = vi.fn(
        () =>
          new Promise<string>((r) => setTimeout(() => r("subagent done"), 200)),
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        subagentBridge: { dispatch, maxConcurrency: 2 },
      });
      const first = session.eval(
        'await task({ description: "d", subagentType: "general" })',
        TIMEOUT,
      );
      await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
      const sibling = await session.eval("40 + 2", TIMEOUT);
      const awaiting = await first;
      expect(awaiting).toMatchObject({ ok: true, value: "subagent done" });
      expect(sibling).toMatchObject({ ok: true, value: 42 });
    });

    it.each([
      [
        "rejects",
        "task({ description: 'd', subagentType: 'general' }); throw new Error('stop')",
      ],
      [
        "times out",
        "task({ description: 'd', subagentType: 'general' }); while (true) {}",
      ],
    ])(
      "should run the next eval after one that %s leaves a task() running",
      async (_name, code) => {
        const dispatch = vi.fn(
          () => new Promise<string>((r) => setTimeout(() => r("late"), 500)),
        );
        session = ReplSession.getOrCreate(uniqueThreadId(), {
          subagentBridge: { dispatch, maxConcurrency: 2 },
        });
        const first = await session.eval(code, 200);
        expect(first.ok).toBe(false);
        const next = await session.eval("1 + 1", TIMEOUT);
        expect(next).toMatchObject({ ok: true, value: 2 });
      },
    );

    it("should restart lazily after being disposed mid-task()", async () => {
      const dispatch = vi.fn(
        () => new Promise<string>((r) => setTimeout(() => r("late"), 500)),
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        subagentBridge: { dispatch, maxConcurrency: 2 },
      });
      const pending = session.eval(
        "await task({ description: 'd', subagentType: 'general' })",
        TIMEOUT,
      );
      await new Promise((r) => setTimeout(r, 50));
      session.dispose();
      expect((await pending).error?.message).toContain("disposed");
      const next = await session.eval("1 + 1", TIMEOUT);
      expect(next).toMatchObject({ ok: true, value: 2 });
      await new Promise((r) => setTimeout(r, 500));
    });

    it("should dispose a session with a call in flight without breaking later tool calls", async () => {
      const finished: string[] = [];
      const interrupted = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("slow_read", 100, finished)],
      });
      const rejected = await interrupted.eval(
        "tools.slowRead({}); throw new Error('stop')",
        TIMEOUT,
      );
      expect(rejected.ok).toBe(false);
      interrupted.dispose();
      await new Promise((r) => setTimeout(r, 200));
      expect(finished).toEqual(["slow_read"]);

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [trackedTool("echo", 0, [])],
      });
      const result = await session.eval("await tools.echo({})", TIMEOUT);
      expect(result).toMatchObject({ ok: true, value: "echo done" });
    });
  });

  describe("sandbox isolation", () => {
    it("should not expose process", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      expect((await session.eval("typeof process", TIMEOUT)).value).toBe(
        "undefined",
      );
    });

    it("should not expose require", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      expect((await session.eval("typeof require", TIMEOUT)).value).toBe(
        "undefined",
      );
    });

    it("should not expose fetch", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      expect((await session.eval("typeof fetch", TIMEOUT)).value).toBe(
        "undefined",
      );
    });

    it("should have standard built-ins", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      expect((await session.eval("JSON.stringify({a:1})", TIMEOUT)).value).toBe(
        '{"a":1}',
      );
      expect((await session.eval("Math.max(1,2,3)", TIMEOUT)).value).toBe(3);
    });
  });

  describe("sandbox globals", () => {
    it("should not expose readFile as a global", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("typeof readFile", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe("undefined");
    });

    it("should not expose writeFile as a global", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());
      const result = await session.eval("typeof writeFile", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe("undefined");
    });
  });

  describe("PTC file tools", () => {
    it("should read files via PTC tool", async () => {
      const { readTool, writeTool, store } = createInMemoryFileTools();
      store.set("/data.json", '{"n":42}');
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool, writeTool],
      });

      const result = await session.eval(
        'const raw = await tools.readFile({ path: "/data.json" }); JSON.parse(raw).n',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(42);
    });

    it("should error on missing files via PTC tool", async () => {
      const { readTool, writeTool } = createInMemoryFileTools();
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool, writeTool],
      });

      const result = await session.eval(
        'var msg; try { await tools.readFile({ path: "/missing" }) } catch(e) { msg = e.message }\nmsg',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toContain("ENOENT");
    });

    it("should write and read back in the same eval", async () => {
      const { readTool, writeTool } = createInMemoryFileTools();
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool, writeTool],
      });

      const result = await session.eval(
        `await tools.writeFile({ path: "/f.txt", content: "hello" });
         await tools.readFile({ path: "/f.txt" })`,
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("hello");
    });

    it("should write in one eval and read in the next", async () => {
      const { readTool, writeTool } = createInMemoryFileTools();
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool, writeTool],
      });

      await session.eval(
        'await tools.writeFile({ path: "/out.txt", content: "persisted" })',
        TIMEOUT,
      );
      const result = await session.eval(
        'await tools.readFile({ path: "/out.txt" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("persisted");
    });

    it("strips read_file's status header before handing content to sandboxed code", async () => {
      const readTool = tool(
        async () => '@@ lines 1-2 of 2 @@\n{"a":1}\n{"b":2}',
        {
          name: "read_file",
          description: "Read a file",
          schema: z.object({ path: z.string() }),
        },
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool],
      });

      const result = await session.eval(
        'await tools.readFile({ path: "/data.json" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe('{"a":1}\n{"b":2}');
    });

    it("does not mistake a diff hunk header for read_file's status header", async () => {
      const readTool = tool(
        async () => "@@ -1,3 +1,4 @@\ncontext\n-old\n+new",
        {
          name: "read_file",
          description: "Read a file",
          schema: z.object({ path: z.string() }),
        },
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool],
      });

      const result = await session.eval(
        'await tools.readFile({ path: "/change.patch" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("@@ -1,3 +1,4 @@\ncontext\n-old\n+new");
    });

    it("does not strip a header-shaped line preceded by non-notice content from a custom read_file tool", async () => {
      const readTool = tool(
        async () => "Example output:\n@@ lines 1-2 of 2 @@\nhello\nworld",
        {
          name: "read_file",
          description: "Read a file",
          schema: z.object({ path: z.string() }),
        },
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool],
      });

      const result = await session.eval(
        'await tools.readFile({ path: "/docs.md" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(
        "Example output:\n@@ lines 1-2 of 2 @@\nhello\nworld",
      );
    });

    it("does not treat an arbitrary bracketed line as a recognized notice", async () => {
      const readTool = tool(
        async () => "[example]\n@@ lines 1-2 of 2 @@\nhello\nworld",
        {
          name: "read_file",
          description: "Read a file",
          schema: z.object({ path: z.string() }),
        },
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool],
      });

      const result = await session.eval(
        'await tools.readFile({ path: "/docs.md" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe(
        "[example]\n@@ lines 1-2 of 2 @@\nhello\nworld",
      );
    });

    it("strips a real truncation notice together with the header", async () => {
      const readTool = tool(
        async () =>
          "[Output was truncated due to size limits. The file content is very large.]\n@@ lines 1-2 of 100 | truncated due to size @@\nhello\nworld",
        {
          name: "read_file",
          description: "Read a file",
          schema: z.object({ path: z.string() }),
        },
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool],
      });

      const result = await session.eval(
        'await tools.readFile({ path: "/large.txt" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("hello\nworld");
    });

    it("strips a real offset-clamp notice together with the header", async () => {
      const readTool = tool(
        async () =>
          "[Requested offset -1 is before the start of the file; read from line 1 instead.]\n@@ lines 1-2 of 2 @@\nhello\nworld",
        {
          name: "read_file",
          description: "Read a file",
          schema: z.object({ path: z.string() }),
        },
      );
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [readTool],
      });

      const result = await session.eval(
        'await tools.readFile({ path: "/notes.txt" })',
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("hello\nworld");
    });
  });

  describe("PTC call budget", () => {
    const greetTool = tool(
      async (input: { name: string }) => `hello ${input.name}`,
      {
        name: "greet",
        description: "Greet someone",
        schema: z.object({ name: z.string() }),
      },
    );

    it("should reject on the call that exceeds the budget", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [greetTool],
        maxPtcCalls: 1,
      });

      const result = await session.eval(
        `await tools.greet({ name: "a" });
         await tools.greet({ name: "b" });`,
        TIMEOUT,
      );

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("PTC call budget");
    });

    it("should succeed when calls stay within the budget", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [greetTool],
        maxPtcCalls: 2,
      });

      const result = await session.eval(
        `const a = await tools.greet({ name: "a" });
         const b = await tools.greet({ name: "b" });
         a + " " + b`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toBe("hello a hello b");
    });

    it("should reset the budget between evals", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [greetTool],
        maxPtcCalls: 1,
      });

      const first = await session.eval(
        `await tools.greet({ name: "a" })`,
        TIMEOUT,
      );
      const second = await session.eval(
        `await tools.greet({ name: "b" })`,
        TIMEOUT,
      );

      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
    });

    it("should allow unlimited calls when maxPtcCalls is null", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [greetTool],
        maxPtcCalls: null,
      });

      // Build a string that makes more calls than DEFAULT_MAX_PTC_CALLS
      const calls = Array.from(
        { length: 300 },
        (_, i) => `await tools.greet({ name: "${i}" })`,
      ).join(";\n");

      const result = await session.eval(calls, TIMEOUT * 6);

      expect(result.ok).toBe(true);
    });

    it("should surface budget message via JS try/catch", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [greetTool],
        maxPtcCalls: 1,
      });

      const result = await session.eval(
        `var msg;
         await tools.greet({ name: "a" });
         try { await tools.greet({ name: "b" }) } catch (e) { msg = e.message }
         msg`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toContain("PTC call budget");
    });

    it("should reject Promise.all when any call exceeds the budget", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [greetTool],
        maxPtcCalls: 1,
      });

      const result = await session.eval(
        `await Promise.all([
           tools.greet({ name: "a" }),
           tools.greet({ name: "b" }),
         ])`,
        TIMEOUT,
      );

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("PTC call budget");
    });
  });

  describe("PTC (programmatic tool calling)", () => {
    it("should call tools with await", async () => {
      const addTool = tool(async (input) => String(input.a + input.b), {
        name: "add",
        description: "Add two numbers",
        schema: z.object({ a: z.number(), b: z.number() }),
      });

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [addTool],
      });

      const result = await session.eval(
        "await tools.add({ a: 3, b: 4 })",
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toBe("7");
    });

    it("should auto-resolve promises without explicit await", async () => {
      const addTool = tool(async (input) => String(input.a + input.b), {
        name: "add",
        description: "Add two numbers",
        schema: z.object({ a: z.number(), b: z.number() }),
      });

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [addTool],
      });

      const result = await session.eval("tools.add({ a: 10, b: 5 })", TIMEOUT);
      expect(result.ok).toBe(true);
      expect(result.value).toBe("15");
    });

    it("should inject multiple tools", async () => {
      const upperTool = tool(async (input) => input.text.toUpperCase(), {
        name: "upper",
        description: "Uppercase a string",
        schema: z.object({ text: z.string() }),
      });
      const lowerTool = tool(async (input) => input.text.toLowerCase(), {
        name: "lower",
        description: "Lowercase a string",
        schema: z.object({ text: z.string() }),
      });

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [upperTool, lowerTool],
      });

      const r1 = await session.eval(
        'await tools.upper({ text: "hello" })',
        TIMEOUT,
      );
      expect(r1.value).toBe("HELLO");

      const r2 = await session.eval(
        'await tools.lower({ text: "WORLD" })',
        TIMEOUT,
      );
      expect(r2.value).toBe("world");
    });

    it("accepts original tool names without listing the aliases", async () => {
      const webSearch = tool(async () => "search result", {
        name: "web_search",
        description: "Search the web",
        schema: z.object({}),
      });
      const getPage = tool(async () => "page result", {
        name: "get-page",
        description: "Fetch a page",
        schema: z.object({}),
      });
      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [webSearch, getPage],
      });

      const result = await session.eval(
        `return [await tools.webSearch({}), await tools.web_search({}),
          await tools["get-page"]({}), "web_search" in tools,
          Object.getOwnPropertyNames(tools), Object.prototype.toString.call(tools)]`,
        TIMEOUT,
      );
      expect(result.value).toEqual([
        "search result",
        "search result",
        "page result",
        true,
        ["webSearch", "getPage"],
        "[object Object]",
      ]);
    });

    it("should support Promise.all for concurrent tool calls", async () => {
      const echoTool = tool(async (input) => `echo-${input.id}`, {
        name: "echo",
        description: "Echo back an id",
        schema: z.object({ id: z.number() }),
      });

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [echoTool],
      });

      const result = await session.eval(
        `const results = await Promise.all([
          tools.echo({ id: 1 }),
          tools.echo({ id: 2 }),
          tools.echo({ id: 3 }),
        ]);
        results`,
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toEqual(["echo-1", "echo-2", "echo-3"]);
    });

    it("should handle tool errors gracefully", async () => {
      const failingTool = tool(
        async (): Promise<string> => {
          throw new Error("tool broke");
        },
        {
          name: "failing",
          description: "Always fails",
          schema: z.object({}),
        },
      );

      session = ReplSession.getOrCreate(uniqueThreadId(), {
        tools: [failingTool],
      });

      const result = await session.eval(
        "var msg; try { await tools.failing({}) } catch(e) { msg = e.message }\nmsg",
        TIMEOUT,
      );
      expect(result.ok).toBe(true);
      expect(result.value).toContain("tool broke");
    });
  });

  describe("session dedup", () => {
    it("should share runtime state for the same id", async () => {
      const id = uniqueThreadId();
      const s1 = ReplSession.getOrCreate(id);
      await s1.eval("var shared = 42", TIMEOUT);
      const s2 = ReplSession.getOrCreate(id);
      expect(s1).toBe(s2);
      const result = await s2.eval("shared", TIMEOUT);
      expect(result.value).toBe(42);
      session = s1;
    });

    it("should not create multiple sessions for the same thread", async () => {
      const id = uniqueThreadId();
      const s1 = ReplSession.getOrCreate(id);
      const s2 = ReplSession.getOrCreate(id);
      const s3 = ReplSession.getOrCreate(id);
      expect(s1).toBe(s2);
      expect(s2).toBe(s3);
      expect(ReplSession.get(id)).toBe(s1);
      session = s1;
    });

    it("should isolate runtime state for different ids", async () => {
      const s1 = ReplSession.getOrCreate(uniqueThreadId());
      const s2 = ReplSession.getOrCreate(uniqueThreadId());
      await s1.eval("var x = 1", TIMEOUT);
      const result = await s2.eval("typeof x", TIMEOUT);
      expect(result.value).toBe("undefined");
      s1.dispose();
      session = s2;
    });
  });

  describe("serialization", () => {
    it("should serialize to JSON and restore", async () => {
      const id = uniqueThreadId();
      session = ReplSession.getOrCreate(id);
      await session.eval("var x = 99", TIMEOUT);

      const json = session.toJSON();
      expect(json).toEqual({ id });

      const restored = ReplSession.fromJSON(json);
      expect(restored).toBe(session);
      const result = await restored.eval("x", TIMEOUT);
      expect(result.value).toBe(99);
    });

    it("should survive round-trip through JSON.stringify/parse", async () => {
      const id = uniqueThreadId();
      session = ReplSession.getOrCreate(id);
      await session.eval("var msg = 'hello'", TIMEOUT);

      const serialized = JSON.stringify(session);
      const restored = ReplSession.fromJSON(JSON.parse(serialized));
      const result = await restored.eval("msg", TIMEOUT);
      expect(result.value).toBe("hello");
    });
  });

  describe("session deletion", () => {
    it("should not remove a replacement session when a stale one is disposed", () => {
      const stale = ReplSession.getOrCreate("replaced-key");
      stale.dispose();
      const replacement = ReplSession.getOrCreate("replaced-key");
      stale.dispose();
      expect(ReplSession.get("replaced-key")).toBe(replacement);
      replacement.dispose();
    });

    it("should dispose and remove an existing session", () => {
      const session = ReplSession.getOrCreate("test-key");
      expect(ReplSession.get("test-key")).toBe(session);
      ReplSession.deleteSession("test-key");
      expect(ReplSession.get("test-key")).toBeNull();
    });

    it("should no-op for a key that does not exist", () => {
      expect(() => ReplSession.deleteSession("nonexistent")).not.toThrow();
    });
  });

  describe("subagent bridge", () => {
    function createSubagentSession(
      dispatch: (input: {
        description: string;
        subagentType: string;
        responseSchema?: Record<string, unknown>;
      }) => Promise<unknown>,
      maxConcurrency = 16,
    ) {
      return ReplSession.getOrCreate(uniqueThreadId(), {
        subagentBridge: { dispatch, maxConcurrency },
      });
    }

    it("should invoke dispatch with correct arguments", async () => {
      const dispatch = vi.fn().mockResolvedValue("done");
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `await task({ description: "find bugs", subagentType: "researcher" })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toBe("done");
      expect(dispatch).toHaveBeenCalledWith({
        description: "find bugs",
        subagentType: "researcher",
      });
    });

    it("should pass responseSchema to dispatch", async () => {
      const dispatch = vi.fn().mockResolvedValue({ bugs: [] });
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `await task({
          description: "analyze",
          subagentType: "coder",
          responseSchema: { type: "object", properties: { bugs: { type: "array" } } },
        })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toEqual({ bugs: [] });
      expect(dispatch).toHaveBeenCalledWith({
        description: "analyze",
        subagentType: "coder",
        responseSchema: {
          type: "object",
          properties: { bugs: { type: "array" } },
        },
      });
    });

    it("should return structured objects as native JS values", async () => {
      const structured = { items: [{ name: "a" }, { name: "b" }], count: 2 };
      const dispatch = vi.fn().mockResolvedValue(structured);
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `const r = await task({ description: "list", subagentType: "worker" });
         r.items[1].name + ":" + r.count`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toBe("b:2");
    });

    it("should reject when description is missing", async () => {
      const dispatch = vi.fn();
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `await task({ subagentType: "researcher" })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("description");
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("should reject when subagentType is missing", async () => {
      const dispatch = vi.fn();
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `await task({ description: "do something" })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("subagentType");
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("should reject unknown keys", async () => {
      const dispatch = vi.fn();
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `await task({ description: "x", subagentType: "y", badKey: true })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("unknown keys");
      expect(result.error?.message).toContain("badKey");
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("should reject non-object argument", async () => {
      const dispatch = vi.fn();
      session = createSubagentSession(dispatch);

      const result = await session.eval(`await task("not an object")`, TIMEOUT);

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("expected an object");
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("should reject non-object responseSchema", async () => {
      const dispatch = vi.fn();
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `await task({ description: "x", subagentType: "y", responseSchema: "bad" })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("responseSchema");
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("should propagate dispatch errors to guest code", async () => {
      const dispatch = vi.fn().mockRejectedValue(new Error("subagent crashed"));
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `let caught = "none";
         try {
           await task({ description: "x", subagentType: "y" });
         } catch (e) {
           caught = e.message;
         }
         caught`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toBe("subagent crashed");
    });

    it("should be frozen and non-writable on globalThis", async () => {
      const dispatch = vi.fn().mockResolvedValue("ok");
      session = createSubagentSession(dispatch);

      const result = await session.eval(
        `const frozen = Object.isFrozen(task);
         const desc = Object.getOwnPropertyDescriptor(globalThis, "task");
         ({ frozen, writable: desc.writable, configurable: desc.configurable })`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(result.value).toEqual({
        frozen: true,
        writable: false,
        configurable: false,
      });
    });

    it("should gate concurrency via queue", async () => {
      let concurrentCalls = 0;
      let maxConcurrentCalls = 0;
      const dispatch = vi.fn().mockImplementation(async () => {
        concurrentCalls++;
        maxConcurrentCalls = Math.max(maxConcurrentCalls, concurrentCalls);
        await new Promise((r) => setTimeout(r, 50));
        concurrentCalls--;
        return "done";
      });
      session = createSubagentSession(dispatch, 2);

      const result = await session.eval(
        `await Promise.all([
          task({ description: "a", subagentType: "w" }),
          task({ description: "b", subagentType: "w" }),
          task({ description: "c", subagentType: "w" }),
        ])`,
        TIMEOUT,
      );

      expect(result.ok).toBe(true);
      expect(dispatch).toHaveBeenCalledTimes(3);
      expect(maxConcurrentCalls).toBeLessThanOrEqual(2);
    });

    it("should not install task when bridge is not configured", async () => {
      session = ReplSession.getOrCreate(uniqueThreadId());

      const result = await session.eval(`typeof globalThis.task`, TIMEOUT);

      expect(result.ok).toBe(true);
      expect(result.value).toBe("undefined");
    });
  });
});
