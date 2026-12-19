import { ChatOpenAI, ChatOpenAIResponses } from "@langchain/openai";
import {
  initChatModel,
  modelFallbackMiddleware,
  type ModelRequest,
} from "langchain";
import { describe, expect, it, vi } from "vitest";
import { createDeepAgent } from "../agent.js";
import { createGatewayPromptCachingMiddleware } from "./gateway_prompt_caching.js";

const GATEWAY = "https://gateway.smith.langchain.com/v1";
const CLAUDE = "anthropic/claude-sonnet-4-6";
const fields = {
  model: CLAUDE,
  apiKey: "test-key",
  useResponsesApi: true,
  configuration: { baseURL: GATEWAY },
};

async function observeCall(
  model: ModelRequest["model"],
  modelSettings?: ModelRequest["modelSettings"],
) {
  const handler = vi.fn();
  const request = { model, modelSettings } as ModelRequest;
  await createGatewayPromptCachingMiddleware().wrapModelCall!(request, handler);
  return { request, forwarded: handler.mock.calls[0][0] as ModelRequest };
}

function mockResponseFetch(result: Response) {
  return vi.fn(async (_url: string, _init?: RequestInit) => result);
}

function responsesResult() {
  return Response.json({
    id: "resp_test",
    object: "response",
    status: "completed",
    model: CLAUDE,
    output: [
      {
        type: "message",
        id: "msg_test",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Done", annotations: [] }],
      },
    ],
  });
}

describe("LangSmith Gateway prompt caching", () => {
  it.each([
    "http://gateway.smith.langchain.com/v1",
    "https://gateway.smith.langchain.com.example.org/v1",
    "https://gateway.smith.langchain.com@api.openai.com/v1",
    "https://api.openai.com/v1",
    "https://gateway.smith.langchain.com:8443/v1",
    "not-a-url",
  ])("does not opt in requests to %s", async (baseURL) => {
    const { request, forwarded } = await observeCall(
      new ChatOpenAI({
        ...fields,
        configuration: { baseURL },
      }),
    );
    expect(forwarded).toBe(request);
  });

  it.each([
    { model: "openai/gpt-4o-mini" },
    { model: "claude-sonnet-4-6" },
    { useResponsesApi: false },
    { modelKwargs: { model: "openai/gpt-4o-mini" } },
    { modelKwargs: { prompt_cache_key: "custom" } },
    { promptCacheKey: "custom" },
  ])("leaves model overrides %j alone", async (overrides) => {
    const { request, forwarded } = await observeCall(
      new ChatOpenAI({ ...fields, ...overrides }),
    );
    expect(forwarded).toBe(request);
  });

  it.each([
    { model: "openai/gpt-4o-mini" },
    { options: { path: "https://api.openai.com/v1/responses" } },
    { useResponsesApi: false },
    { promptCacheKey: "custom" },
  ])("leaves per-call overrides %j alone", async (settings) => {
    const { request, forwarded } = await observeCall(
      new ChatOpenAI(fields),
      settings,
    );
    expect(forwarded).toBe(request);
  });

  it("uses the actual Responses adapter, not the outer model's configuration", async () => {
    const { request, forwarded } = await observeCall(
      new ChatOpenAI({
        ...fields,
        responses: new ChatOpenAIResponses({
          ...fields,
          configuration: { baseURL: "https://api.openai.com/v1" },
        }),
      }),
    );
    expect(forwarded).toBe(request);
  });

  it("preserves other call settings on the explicit Responses adapter", async () => {
    const settings = { maxRetries: 0 };
    const { request, forwarded } = await observeCall(
      new ChatOpenAIResponses(fields),
      settings,
    );
    expect(forwarded.modelSettings).toEqual({
      ...settings,
      promptCacheKey: "deepagents",
    });
    expect(request.modelSettings).toEqual({ maxRetries: 0 });
  });

  it("opts in immutable initChatModel configurations but not runtime-configurable models", async () => {
    const fixed = await initChatModel(`openai:${CLAUDE}`, fields);
    expect((await observeCall(fixed)).forwarded.modelSettings).toEqual({
      promptCacheKey: "deepagents",
    });
    const dynamic = await initChatModel(`openai:${CLAUDE}`, {
      ...fields,
      configurableFields: ["configuration", "model"],
    });
    const { request, forwarded } = await observeCall(dynamic);
    expect(forwarded).toBe(request);
  });

  it("serializes the hint for Gateway Claude without changing authentication", async () => {
    const fetch = mockResponseFetch(responsesResult());
    vi.stubEnv("LANGSMITH_GATEWAY", "true");
    vi.stubEnv("LANGSMITH_GATEWAY_API_KEY", "test-key");
    vi.stubGlobal("fetch", fetch);
    try {
      await createDeepAgent({ model: `openai:${CLAUDE}` }).invoke({
        messages: [{ role: "user", content: "Hello" }],
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe(
      "https://gateway.smith.langchain.com/openai/v1/responses",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer test-key",
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: CLAUDE,
      prompt_cache_key: "deepagents",
    });
  });

  it("does not carry the Gateway hint over to a non-Gateway fallback", async () => {
    const primaryFetch = mockResponseFetch(
      Response.json({ error: { message: "primary failed" } }, { status: 400 }),
    );
    const fallbackFetch = mockResponseFetch(responsesResult());
    const agent = createDeepAgent({
      model: new ChatOpenAI({
        ...fields,
        configuration: { baseURL: GATEWAY, fetch: primaryFetch },
      }),
      middleware: [
        modelFallbackMiddleware(
          new ChatOpenAI({
            ...fields,
            model: "gpt-4o-mini",
            configuration: {
              baseURL: "https://api.openai.com/v1",
              fetch: fallbackFetch,
            },
          }),
        ),
      ],
    });
    await agent.invoke({ messages: [{ role: "user", content: "Hello" }] });

    expect(
      JSON.parse(String(primaryFetch.mock.calls[0][1]?.body)),
    ).toHaveProperty("prompt_cache_key", "deepagents");
    expect(
      JSON.parse(String(fallbackFetch.mock.calls[0][1]?.body)),
    ).not.toHaveProperty("prompt_cache_key");
  });
});
