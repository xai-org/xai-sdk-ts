import { describe, expect, it } from "vitest";
import { DEFAULT_BASE_URL } from "../src/constants.js";
import { SpaceXSI } from "../src/index.js";
import { buildRealtimeURL } from "../src/realtime.js";
import { completedResponse, jsonResponse, mockFetch } from "./helpers.js";

describe("default base URL", () => {
  it("defaults to https://api.grok.com/v1 and derives the realtime WebSocket URL from it", () => {
    expect(DEFAULT_BASE_URL).toBe("https://api.grok.com/v1");
    expect(new SpaceXSI({ apiKey: "test-key" }).baseURL).toBe("https://api.grok.com/v1");
    expect(buildRealtimeURL(DEFAULT_BASE_URL)).toBe("wss://api.grok.com/v1/realtime");
  });

  it("keeps explicit baseURL values such as https://api.x.ai/v1 working", () => {
    const client = new SpaceXSI({ apiKey: "test-key", baseURL: "https://api.x.ai/v1" });
    expect(client.baseURL).toBe("https://api.x.ai/v1");
    expect(buildRealtimeURL(client.baseURL)).toBe("wss://api.x.ai/v1/realtime");
  });
});

describe("store/include defaults", () => {
  it("defaults store to false and include to encrypted reasoning", async () => {
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));
    await new SpaceXSI({ apiKey: "k", fetch, maxRetries: 0 }).responses.create({
      model: "grok-4.6",
      input: "hi",
    });
    const body = (await captured.requests[0]?.json()) as {
      store: boolean;
      include: Array<string>;
      stream: boolean;
    };
    expect(body.store).toBe(false);
    expect(body.include).toEqual(["reasoning.encrypted_content"]);
    expect(body.stream).toBe(true);
  });

  it("sends stream: false as a plain JSON request", async () => {
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));
    await new SpaceXSI({ apiKey: "k", fetch, maxRetries: 0 }).responses.create({
      model: "grok-4.6",
      input: "hi",
      stream: false,
    });
    const body = (await captured.requests[0]?.json()) as { stream: boolean };
    expect(body.stream).toBe(false);
    expect(captured.requests[0]?.headers.get("accept")).toBe("application/json");
  });

  it("does not auto-include when store is true", async () => {
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));
    await new SpaceXSI({ apiKey: "k", fetch, maxRetries: 0 }).responses.create({
      model: "grok-4.6",
      input: "hi",
      store: true,
    });
    const body = (await captured.requests[0]?.json()) as { store: boolean; include?: Array<string> };
    expect(body.store).toBe(true);
    expect(body.include).toBeUndefined();
  });

  it("merges encrypted reasoning into a caller include list when store is false", async () => {
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));
    await new SpaceXSI({ apiKey: "k", fetch, maxRetries: 0 }).responses.create({
      model: "grok-4.6",
      input: "hi",
      store: false,
      include: ["file_search_call.results"],
    });
    const body = (await captured.requests[0]?.json()) as { include: Array<string> };
    expect(body.include).toEqual(["file_search_call.results", "reasoning.encrypted_content"]);
  });
});
