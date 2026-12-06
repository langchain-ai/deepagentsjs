/**
 * Type definitions for the Daytona Sandbox backend.
 *
 * This module contains all type definitions for the @langchain/daytona package,
 * including options and error types.
 */

import { type SandboxErrorCode, SandboxError } from "deepagents";

/**
 * Supported target regions for Daytona sandboxes.
 *
 * - `us`: United States
 * - `eu`: Europe
 */
export type DaytonaSandboxTarget = "us" | "eu";

/**
 * Configuration options for creating a Daytona Sandbox.
 *
 * @example
 * ```typescript
 * const options: DaytonaSandboxOptions = {
 *   language: "typescript",
 *   timeout: 300, // 5 minutes
 *   target: "us",
 * };
 * ```
 */
export interface DaytonaSandboxOptions {
  /**
   * Primary language for code execution in the sandbox.
   *
   * Determines the runtime environment and code execution tooling.
   *
   * @default "typescript"
   */
  language?: "typescript" | "python" | "javascript";

  /**
   * Custom environment variables to set in the sandbox.
   *
   * These variables will be available to all commands and code executed
   * in the sandbox.
   *
   * @example
   * ```typescript
   * envVars: {
   *   NODE_ENV: "development",
   *   API_KEY: "secret"
   * }
   * ```
   */
  envVars?: Record<string, string>;

  /**
   * Resource allocation for the sandbox.
   *
   * When specifying resources, you must also specify an `image`.
   * Resources cannot be customized when using the default snapshot-based sandbox.
   *
   * @example
   * ```typescript
   * resources: { cpu: 2, memory: 4, disk: 20 }
   * ```
   */
  resources?: {
    /** Number of CPUs to allocate */
    cpu?: number;
    /** Amount of memory in GiB */
    memory?: number;
    /** Amount of disk space in GiB */
    disk?: number;
  };

  /**
   * Custom Docker image to use for the sandbox.
   *
   * When specified, creates a sandbox from this image instead of the default snapshot.
   * This is required when you want to customize resources.
   *
   * @example "node:20" or "python:3.12"
   */
  image?: string;

  /**
   * Snapshot name to use for the sandbox.
   *
   * When specified, creates a sandbox from this snapshot.
   * Cannot be used together with `image`.
   */
  snapshot?: string;

  /**
   * Target region where the sandbox will be created.
   *
   * @default "us"
   */
  target?: DaytonaSandboxTarget;

  /**
   * Auto-stop interval in minutes.
   *
   * The sandbox will automatically stop after being idle for this duration.
   * Set to 0 to disable auto-stop.
   *
   * @default 15
   */
  autoStopInterval?: number;

  /**
   * Auto-archive interval in minutes.
   *
   * The sandbox will automatically archive after being stopped for this duration.
   */
  autoArchiveInterval?: number;

  /**
   * Auto-delete interval in minutes.
   *
   * The sandbox will automatically delete after being stopped for this duration.
   */
  autoDeleteInterval?: number;

  /**
   * Default timeout for command execution in seconds.
   *
   * @default 300 (5 minutes)
   */
  timeout?: number;

  /**
   * Custom labels to attach to the sandbox.
   *
   * Labels can be used for organizing and filtering sandboxes.
   */
  labels?: Record<string, string>;

  /**
   * Initial files to create in the sandbox after initialization.
   *
   * A map of file paths to their contents. Files will be created
   * in the sandbox filesystem before any commands are executed.
   * Parent directories are created automatically.
   *
   * @example
   * ```typescript
   * const options: DaytonaSandboxOptions = {
   *   language: "typescript",
   *   initialFiles: {
   *     "/app/index.js": "console.log('Hello')",
   *     "/app/package.json": '{"name": "test"}',
   *   },
   * };
   * ```
   */
  initialFiles?: Record<string, string>;

  /**
   * Authentication configuration for Daytona API.
   *
   * ### Environment Variable Setup
   *
   * ```bash
   * # Get your API key from https://app.daytona.io
   * export DAYTONA_API_KEY=your_api_key_here
   * ```
   *
   * Or pass the API key directly in this auth configuration.
   */
  auth?: {
    /**
     * Daytona API key.
     * If not provided, reads from `DAYTONA_API_KEY` environment variable.
     */
    apiKey?: string;

    /**
     * Daytona API URL.
     * If not provided, reads from `DAYTONA_API_URL` environment variable
     * or uses the default Daytona API URL.
     *
     * Only Daytona Cloud (`https://app.daytona.io/api`) is supported: the
     * Daytona SDK 2.x refuses custom API URLs, so any other value throws.
     *
     * @deprecated Custom API URLs are no longer supported; omit this option.
     * @default "https://app.daytona.io/api"
     */
    apiUrl?: string;
  };
}

/**
 * Error codes for Daytona Sandbox operations.
 *
 * Used to identify specific error conditions and handle them appropriately.
 */
export type DaytonaSandboxErrorCode =
  | SandboxErrorCode
  /** Authentication failed - check API key configuration */
  | "AUTHENTICATION_FAILED"
  /** Failed to create sandbox - check options and quotas */
  | "SANDBOX_CREATION_FAILED"
  /** Sandbox not found - may have been deleted or expired */
  | "SANDBOX_NOT_FOUND"
  /** Sandbox is not in started state */
  | "SANDBOX_NOT_STARTED"
  /** Resource limits exceeded (CPU, memory, storage) */
  | "RESOURCE_LIMIT_EXCEEDED";

const DAYTONA_SANDBOX_ERROR_SYMBOL = Symbol.for("daytona.sandbox.error");

/**
 * Custom error class for Daytona Sandbox operations.
 *
 * Provides structured error information including:
 * - Human-readable message
 * - Error code for programmatic handling
 * - Original cause for debugging
 *
 * @example
 * ```typescript
 * try {
 *   await sandbox.execute("some command");
 * } catch (error) {
 *   if (error instanceof DaytonaSandboxError) {
 *     switch (error.code) {
 *       case "NOT_INITIALIZED":
 *         await sandbox.initialize();
 *         break;
 *       case "COMMAND_TIMEOUT":
 *         console.error("Command took too long");
 *         break;
 *       default:
 *         throw error;
 *     }
 *   }
 * }
 * ```
 */
export class DaytonaSandboxError extends SandboxError {
  /** Symbol for identifying sandbox error instances */
  [DAYTONA_SANDBOX_ERROR_SYMBOL] = true as const;

  /** Error name for instanceof checks and logging */
  override readonly name = "DaytonaSandboxError";

  /**
   * Creates a new DaytonaSandboxError.
   *
   * @param message - Human-readable error description
   * @param code - Structured error code for programmatic handling
   * @param cause - Original error that caused this error (for debugging)
   */
  constructor(
    message: string,
    public readonly code: DaytonaSandboxErrorCode,
    public override readonly cause?: Error,
  ) {
    super(message, code as SandboxErrorCode, cause);
    // Maintain proper prototype chain for instanceof checks
    Object.setPrototypeOf(this, DaytonaSandboxError.prototype);
  }

  /**
   * Checks if the error is an instance of DaytonaSandboxError.
   *
   * @param error - The error to check
   * @returns True if the error is an instance of DaytonaSandboxError, false otherwise
   */
  static isInstance(error: unknown): error is DaytonaSandboxError {
    return (
      typeof error === "object" &&
      error !== null &&
      (error as Record<symbol, unknown>)[DAYTONA_SANDBOX_ERROR_SYMBOL] === true
    );
  }
}
