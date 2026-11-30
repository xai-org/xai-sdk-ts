import { afterEach, describe, expect, it, vi } from "vitest";
import { assertNodeVersion, readEnvApiKey, sdkLanguage } from "../src/env.js";
import { Grok } from "../src/index.js";
import { completedResponse, createBody, jsonResponse, mockFetch } from "./helpers.js";

function withGlobal<T>(name: string, value: unknown, run: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
  try {
    return run();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
}

describe("runtime attribution", () => {
  it("identifies Bun before its Node compatibility version", () => {
    withGlobal(
      "process",
      { versions: { node: "20.0.0", bun: "1.3.2" }, env: {} },
      () => {
        expect(sdkLanguage()).toBe("bun/1.3");
        expect(() => assertNodeVersion()).not.toThrow();
      },
    );
  });

  it("identifies Deno", () => {
    withGlobal("process", undefined, () =>
      withGlobal("Deno", { version: { deno: "2.5.1" } }, () => {
        expect(sdkLanguage()).toBe("deno/2.5");
      }),
    );
  });

  it("identifies Node and generic JavaScript", () => {
    expect(sdkLanguage()).toMatch(/^node\/\d+\.\d+$/);
    withGlobal("process", undefined, () => {
      expect(sdkLanguage()).toBe("javascript");
    });
  });
});

describe("API key from the environment", () => {
  /** Sets or clears both variables, so a key in the shell that runs the tests can't change a result. */
  function stubApiKeys(keys: { XAI_API_KEY?: string; GROK_API_KEY?: string }): void {
    vi.stubEnv("XAI_API_KEY", keys.XAI_API_KEY);
    vi.stubEnv("GROK_API_KEY", keys.GROK_API_KEY);
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads XAI_API_KEY", async () => {
    stubApiKeys({ XAI_API_KEY: "xai-env-key" });
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));

    expect(readEnvApiKey()).toBe("xai-env-key");
    await new Grok({ fetch }).responses.create(createBody);
    expect(captured.requests[0]?.headers.get("authorization")).toBe("Bearer xai-env-key");
  });

  it("reads GROK_API_KEY when XAI_API_KEY is not set", async () => {
    stubApiKeys({ GROK_API_KEY: "grok-env-key" });
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));

    expect(readEnvApiKey()).toBe("grok-env-key");
    await new Grok({ fetch }).responses.create(createBody);
    expect(captured.requests[0]?.headers.get("authorization")).toBe("Bearer grok-env-key");
  });

  it("prefers XAI_API_KEY when both are set", async () => {
    stubApiKeys({ XAI_API_KEY: "xai-env-key", GROK_API_KEY: "grok-env-key" });
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));

    expect(readEnvApiKey()).toBe("xai-env-key");
    await new Grok({ fetch }).responses.create(createBody);
    expect(captured.requests[0]?.headers.get("authorization")).toBe("Bearer xai-env-key");
  });

  it("falls back to GROK_API_KEY when XAI_API_KEY is empty", async () => {
    stubApiKeys({ XAI_API_KEY: "", GROK_API_KEY: "grok-env-key" });
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));

    expect(readEnvApiKey()).toBe("grok-env-key");
    await new Grok({ fetch }).responses.create(createBody);
    expect(captured.requests[0]?.headers.get("authorization")).toBe("Bearer grok-env-key");
  });

  it("treats an empty GROK_API_KEY as unset", () => {
    stubApiKeys({ GROK_API_KEY: "" });

    expect(readEnvApiKey()).toBeUndefined();
    expect(() => new Grok()).toThrow(/apiKey is missing/);
  });

  it("names both variables in the error for a missing key", () => {
    stubApiKeys({});

    expect(readEnvApiKey()).toBeUndefined();
    expect(() => new Grok()).toThrow(
      "SpaceXSI: apiKey is missing (set XAI_API_KEY or GROK_API_KEY, or pass apiKey)",
    );
  });

  it("prefers the apiKey option to both variables", async () => {
    stubApiKeys({ XAI_API_KEY: "xai-env-key", GROK_API_KEY: "grok-env-key" });
    const { fetch, captured } = mockFetch(() => jsonResponse(completedResponse));

    await new Grok({ apiKey: "option-key", fetch }).responses.create(createBody);
    expect(captured.requests[0]?.headers.get("authorization")).toBe("Bearer option-key");
  });
});
