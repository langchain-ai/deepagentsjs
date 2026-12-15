import { createMiddleware, type ModelRequest } from "langchain";
import { omitPayload } from "@langchain/core/tracers/tracer_langchain";
import type { ChatOpenAI, ChatOpenAIResponses } from "@langchain/openai";
import type { ConfigurableModel } from "langchain/chat_models/universal";

const CHAT_OPENAI_ID = "langchain/chat_models/openai/ChatOpenAI";
const RESPONSES_ID = "langchain/chat_models/openai/ChatOpenAIResponses";
const CONFIGURABLE_ID = "langchain/chat_models/ConfigurableModel";

type AdapterDefaults = { options?: unknown; promptCacheKey?: string };
type ResponsesAdapter = Pick<
  ChatOpenAIResponses,
  | "lc_id"
  | "client"
  | "clientConfig"
  | "model"
  | "modelKwargs"
  | "promptCacheKey"
> & { defaultOptions?: AdapterDefaults };
type OpenAIAdapter = Pick<ChatOpenAI, "useResponsesApi"> & {
  responses?: ResponsesAdapter;
  defaultOptions?: AdapterDefaults;
};

function isAnthropicRoute(model: unknown): boolean {
  return typeof model === "string" && /^anthropic\/.+/.test(model);
}

function isBuiltInGateway(baseURL: unknown): boolean {
  if (typeof baseURL !== "string") return false;
  try {
    const url = new URL(baseURL);
    return (
      url.protocol === "https:" &&
      url.hostname === "gateway.smith.langchain.com" &&
      !url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function hasRequestOverride(options: unknown): boolean {
  return (
    options != null &&
    typeof options === "object" &&
    ("path" in options || "defaultBaseURL" in options || "body" in options)
  );
}

/** Only opt in once routing has selected the final model for this attempt. */
export function createGatewayPromptCachingMiddleware() {
  return createMiddleware({
    name: "GatewayPromptCachingMiddleware",
    tracePolicy: { processInputs: omitPayload },
    async wrapModelCall(request, handler) {
      const { modelSettings: settings } = request;
      if (
        settings &&
        ("promptCacheKey" in settings ||
          "prompt_cache_key" in settings ||
          ("model" in settings && !isAnthropicRoute(settings.model)) ||
          ("useResponsesApi" in settings &&
            settings.useResponsesApi !== true) ||
          hasRequestOverride(settings) ||
          hasRequestOverride(settings.options))
      ) {
        return handler(request);
      }

      const target = await getResponsesAdapter(request.model);
      if (!target) return handler(request);
      const { responses, defaultOptions } = target;
      const { client, clientConfig, model, modelKwargs, promptCacheKey } =
        responses;
      const effectiveModel =
        modelKwargs && Object.hasOwn(modelKwargs, "model")
          ? modelKwargs.model
          : model;
      if (
        !("promptCacheKey" in responses) ||
        !isAnthropicRoute(effectiveModel) ||
        !isBuiltInGateway(client?.baseURL ?? clientConfig?.baseURL) ||
        promptCacheKey != null ||
        (modelKwargs && Object.hasOwn(modelKwargs, "prompt_cache_key")) ||
        defaultOptions?.promptCacheKey != null ||
        hasRequestOverride(defaultOptions) ||
        hasRequestOverride(defaultOptions?.options) ||
        hasRequestOverride(clientConfig)
      ) {
        return handler(request);
      }

      return handler({
        ...request,
        modelSettings: { ...settings, promptCacheKey: "deepagents" },
      });
    },
  });
}

async function getResponsesAdapter(model: ModelRequest["model"]) {
  let candidate = model as ModelRequest["model"] & { lc_id?: string[] };
  if (candidate.lc_id?.join("/") === CONFIGURABLE_ID) {
    const configurable = candidate as unknown as ConfigurableModel;
    if (
      configurable._configurableFields?.length !== 0 ||
      configurable._defaultConfig?.modelProvider !== "openai"
    ) {
      return;
    }
    candidate = await configurable._getModelInstance();
  }

  const id = candidate.lc_id?.join("/");
  if (id === RESPONSES_ID) {
    const responses = candidate as unknown as ResponsesAdapter;
    return { responses, defaultOptions: responses.defaultOptions };
  }
  if (id === CHAT_OPENAI_ID) {
    const { responses, useResponsesApi, defaultOptions } =
      candidate as unknown as OpenAIAdapter;
    if (
      useResponsesApi === true &&
      responses?.lc_id?.join("/") === RESPONSES_ID
    ) {
      return { responses, defaultOptions };
    }
  }
  return undefined;
}
