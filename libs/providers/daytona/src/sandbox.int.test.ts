/**
 * Integration tests for DaytonaSandbox.
 *
 * These tests require a valid DAYTONA_API_KEY environment variable.
 * Run with: pnpm test:int
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  sandboxStandardTests,
  withRetry,
} from "@langchain/sandbox-standard-tests/vitest";
import os from "node:os";

import { DaytonaSandbox } from "./index.js";

const TEST_TIMEOUT = 120_000; // 2 minutes
const TYPESCRIPT_TEST_IMAGE = "node:24.22.1-bookworm-slim";

/**
 * Identify sandboxes created by this test execution. GitHub run ID and attempt
 * prevent cleanup in one CI run from deleting sandboxes owned by another.
 */
const TEST_RUN_ID = process.env.GITHUB_RUN_ID
  ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? "1"}`
  : `local-${process.pid}-${Date.now()}`;

const CI_LABELS: Record<string, string> = {
  purpose: "integration-test",
  package: "@langchain/daytona",
  node: process.version,
  os: os.platform(),
  run: TEST_RUN_ID,
};

/** Remove any sandboxes left behind by this test execution. */
afterAll(async () => {
  await DaytonaSandbox.deleteAll(CI_LABELS);
}, TEST_TIMEOUT);

sandboxStandardTests({
  name: "DaytonaSandbox",
  timeout: TEST_TIMEOUT,
  createSandbox: async (options) =>
    DaytonaSandbox.create({
      language: "typescript",
      // A cancelled test process never reaches afterAll; delete its stopped
      // sandboxes within 20 minutes (5-minute auto-stop + 15-minute TTL).
      autoStopInterval: 5,
      autoDeleteInterval: 15,
      labels: CI_LABELS,
      ...options,
    }),
  closeSandbox: (sandbox) => sandbox.close(),
  resolvePath: (name) => name,
});

describe("DaytonaSandbox Provider-Specific Tests", () => {
  let sandbox: DaytonaSandbox;

  beforeAll(async () => {
    sandbox = await withRetry(() =>
      DaytonaSandbox.create({
        language: "typescript",
        image: TYPESCRIPT_TEST_IMAGE,
        autoStopInterval: 5,
        autoDeleteInterval: 15,
        labels: CI_LABELS,
      }),
    );
  }, TEST_TIMEOUT);

  afterAll(async () => {
    try {
      await sandbox?.close();
    } catch {
      // Ignore cleanup errors
    }
  }, TEST_TIMEOUT);

  it(
    "should execute node command",
    async () => {
      const result = await sandbox.execute("node --version");

      expect(result.exitCode).toBe(0);
      expect(result.output).toMatch(/v\d+\.\d+\.\d+/);
    },
    TEST_TIMEOUT,
  );

  it(
    "should get working directory",
    async () => {
      const workDir = await sandbox.getWorkDir();

      expect(workDir).toBeTruthy();
      expect(typeof workDir).toBe("string");
    },
    TEST_TIMEOUT,
  );

  it(
    "should get user home directory",
    async () => {
      const homeDir = await sandbox.getUserHomeDir();

      expect(homeDir).toBeTruthy();
      expect(typeof homeDir).toBe("string");
    },
    TEST_TIMEOUT,
  );

  it(
    "should run TypeScript code",
    async () => {
      const encoder = new TextEncoder();
      const tsCode = `
const greeting: string = "Hello, TypeScript!";
console.log(greeting);

const add = (a: number, b: number): number => a + b;
console.log(\`2 + 3 = \${add(2, 3)}\`);
`;

      const [upload] = await sandbox.uploadFiles([
        ["script.ts", encoder.encode(tsCode)],
      ]);
      expect(upload.error, "Uploading script.ts").toBeNull();

      const result = await sandbox.execute("node script.ts");

      expect(result.exitCode, result.output).toBe(0);
      expect(result.output).toContain("Hello, TypeScript!");
      expect(result.output).toContain("2 + 3 = 5");
    },
    TEST_TIMEOUT,
  );
});

describe("DaytonaSandbox TypeScript initialFiles", () => {
  let sandbox: DaytonaSandbox;

  beforeAll(async () => {
    const tsCode = `
const greeting: string = "Hello from initialFiles!";
console.log(greeting);

interface User {
  name: string;
  age: number;
}

const user: User = { name: "Alice", age: 30 };
console.log(\`User: \${user.name}, Age: \${user.age}\`);
`;

    sandbox = await withRetry(() =>
      DaytonaSandbox.create({
        language: "typescript",
        image: TYPESCRIPT_TEST_IMAGE,
        autoStopInterval: 5,
        autoDeleteInterval: 15,
        labels: { ...CI_LABELS, purpose: "integration-test-typescript" },
        initialFiles: {
          "main.ts": tsCode,
        },
      }),
    );
  }, TEST_TIMEOUT);

  afterAll(async () => {
    try {
      await sandbox?.close();
    } catch {
      // Ignore cleanup errors
    }
  }, TEST_TIMEOUT);

  it(
    "should create sandbox with TypeScript files and execute them",
    async () => {
      expect(sandbox.isRunning).toBe(true);

      const result = await sandbox.execute("node main.ts");
      expect(result.exitCode, result.output).toBe(0);
      expect(result.output).toContain("Hello from initialFiles!");
      expect(result.output).toContain("User: Alice, Age: 30");
    },
    TEST_TIMEOUT,
  );
});
