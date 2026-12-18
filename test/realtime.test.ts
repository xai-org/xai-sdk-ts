import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APIConnectionError,
  APIError,
  APIProtocolError,
  AbortError,
  Grok,
  RealtimeConnection,
  SpaceXSI,
  TimeoutError,
  connectRealtime,
  type RealtimeServerEvent,
  type RealtimeWebSocket,
  type RealtimeWebSocketConstructor,
} from "../src/index.js";
import { buildRealtimeURL, isKnownRealtimeServerEventType } from "../src/realtime.js";

type Listener = (event: unknown) => void;

class MockWebSocket implements RealtimeWebSocket {
  static instances: Array<MockWebSocket> = [];
  static autoOpen = true;
  static syncOpen = false;
  static initialReadyState: number | null = null;
  static readonlyBinaryType = false;
  static throwOnConstruct: Error | null = null;

  readonly url: string;
  readonly init: unknown;
  readyState = 0;
  #binaryType = "blob";
  readonly sent: Array<string | ArrayBuffer | ArrayBufferView> = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  readonly listeners = new Map<string, Set<Listener>>();

  constructor(url: string, init?: unknown) {
    if (MockWebSocket.throwOnConstruct) {
      throw MockWebSocket.throwOnConstruct;
    }
    this.url = url;
    this.init = init;
    MockWebSocket.instances.push(this);
    if (MockWebSocket.initialReadyState !== null) {
      this.readyState = MockWebSocket.initialReadyState;
    } else if (MockWebSocket.syncOpen) {
      this.readyState = 1;
    } else if (MockWebSocket.autoOpen) {
      queueMicrotask(() => {
        if (this.readyState === 0) this.emitOpen();
      });
    }
  }

  get binaryType(): string {
    return this.#binaryType;
  }

  set binaryType(value: string) {
    if (MockWebSocket.readonlyBinaryType) {
      throw new TypeError("binaryType is read-only");
    }
    this.#binaryType = value;
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => {
      this.#dispatch("close", {
        code: code ?? 1000,
        reason: reason ?? "",
        wasClean: true,
      });
    });
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.#dispatch("open", {});
  }

  emitMessage(data: unknown): void {
    this.#dispatch("message", { data });
  }

  emitJson(payload: unknown): void {
    this.emitMessage(JSON.stringify(payload));
  }

  emitError(event: unknown = new Error("socket failed")): void {
    this.#dispatch("error", event instanceof Error ? { error: event, message: event.message } : event);
  }

  emitClose(code = 1000, reason = "", wasClean = true): void {
    this.readyState = 3;
    this.#dispatch("close", { code, reason, wasClean });
  }

  #dispatch(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of Array.from(set)) listener(event);
  }
}

class WsLikeWebSocket extends EventEmitter implements RealtimeWebSocket {
  static instances: Array<WsLikeWebSocket> = [];

  readyState = 0;
  binaryType = "nodebuffer";
  readonly url: string;

  constructor(url: string) {
    super();
    this.url = url;
    WsLikeWebSocket.instances.push(this);
  }

  send(_data: string | ArrayBuffer | ArrayBufferView): void {}

  close(): void {
    if (this.readyState === 3) return;
    const wasConnecting = this.readyState === 0;
    this.readyState = 2;
    if (wasConnecting) {
      // Mirrors the `ws` package emitting "error" on EventEmitter when closed before open.
      this.emit("error", new Error("WebSocket was closed before the connection was established"));
    }
    queueMicrotask(() => {
      this.readyState = 3;
      this.emit("close", { code: 1006, reason: "", wasClean: false });
    });
  }

  addEventListener(type: "open" | "message" | "error" | "close", listener: Listener): void {
    this.on(type, listener);
  }

  removeEventListener(type: "open" | "message" | "error" | "close", listener: Listener): void {
    this.off(type, listener);
  }
}

const WsLikeWS = WsLikeWebSocket as unknown as RealtimeWebSocketConstructor;

const MockWS = MockWebSocket as unknown as RealtimeWebSocketConstructor;

async function withGlobalAsync<T>(name: string, value: unknown, run: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
  try {
    return await run();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
}

function encodeServerTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

const servers = new Set<ReturnType<typeof createServer>>();
const sockets = new Set<Duplex>();

afterEach(async () => {
  MockWebSocket.instances = [];
  MockWebSocket.autoOpen = true;
  MockWebSocket.syncOpen = false;
  MockWebSocket.initialReadyState = null;
  MockWebSocket.readonlyBinaryType = false;
  MockWebSocket.throwOnConstruct = null;
  WsLikeWebSocket.instances = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    Array.from(
      servers,
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  servers.clear();
});

describe("buildRealtimeURL", () => {
  it("converts https and http base URLs and appends query parameters", () => {
    expect(buildRealtimeURL("https://api.grok.com/v1")).toBe("wss://api.grok.com/v1/realtime");
    expect(buildRealtimeURL("https://api.grok.com/v1/")).toBe("wss://api.grok.com/v1/realtime");
    expect(buildRealtimeURL("http://localhost:8080/v1")).toBe("ws://localhost:8080/v1/realtime");
    expect(buildRealtimeURL("wss://custom.x.ai/v1")).toBe("wss://custom.x.ai/v1/realtime");
    expect(buildRealtimeURL("ws://127.0.0.1:9000/v1")).toBe("ws://127.0.0.1:9000/v1/realtime");

    const withParams = new URL(
      buildRealtimeURL("https://api.grok.com/v1", {
        model: "grok-voice-latest",
        call_id: "call_123",
        conversation_id: "conv_456",
        reasoning: { effort: "none" },
      }),
    );
    expect(withParams.protocol).toBe("wss:");
    expect(withParams.pathname).toBe("/v1/realtime");
    expect(withParams.searchParams.get("model")).toBe("grok-voice-latest");
    expect(withParams.searchParams.get("call_id")).toBe("call_123");
    expect(withParams.searchParams.get("conversation_id")).toBe("conv_456");
    expect(withParams.searchParams.get("reasoning.effort")).toBe("none");
  });

  it("rejects unsupported URL protocols", () => {
    expect(() => buildRealtimeURL("ftp://api.grok.com/v1")).toThrow(TypeError);
  });
});

describe("client.voice.realtime.connect (server auth)", () => {
  it("sends Authorization and SDK headers via WebSocket init options", async () => {
    const client = new Grok({
      apiKey: "server-api-key",
      baseURL: "https://api.grok.com/v1",
      defaultHeaders: { "X-Team": "voice-eng", "X-Override": "from-default" },
    });

    const conn = await client.voice.realtime.connect({
      model: "grok-voice-latest",
      call_id: "call_abc",
      conversation_id: "conv_xyz",
      reasoning: { effort: "high" },
      headers: { "X-Override": "from-call" },
      WebSocket: MockWS,
    });

    expect(conn).toBeInstanceOf(RealtimeConnection);
    expect(conn.isOpen).toBe(true);
    expect(conn.readyState).toBe(1);

    const ws = MockWebSocket.instances[0]!;
    expect(ws.binaryType).toBe("arraybuffer");
    expect(ws.url).toBe(
      "wss://api.grok.com/v1/realtime?model=grok-voice-latest&call_id=call_abc&conversation_id=conv_xyz&reasoning.effort=high",
    );
    expect(conn.url).toBe(ws.url);

    const headers = (ws.init as { headers: Record<string, string> }).headers;
    expect(headers.authorization).toBe("Bearer server-api-key");
    expect(headers["x-team"]).toBe("voice-eng");
    expect(headers["x-override"]).toBe("from-call");
    expect(headers["x-client-request-id"]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(headers["xai-sdk-version"]).toMatch(/^typescript\//);
    expect(headers["xai-sdk-language"]).toMatch(/^node\//);
    expect(headers["user-agent"]).toMatch(/^xai-sdk\//);
  });

  it("refuses API key realtime connections in browsers and Workers", async () => {
    const client = new SpaceXSI({ apiKey: "server-api-key", dangerouslyAllowBrowser: true });
    await withGlobalAsync("window", { document: {} }, async () => {
      await expect(client.voice.realtime.connect({ WebSocket: MockWS })).rejects.toThrow(
        /cannot authenticate with an API key in browsers or Workers/i,
      );
    });
    await withGlobalAsync("WorkerGlobalScope", function WorkerGlobalScope() {}, async () => {
      await expect(client.voice.realtime.connect({ WebSocket: MockWS })).rejects.toThrow(
        /cannot authenticate with an API key in browsers or Workers/i,
      );
    });
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("rejects with APIConnectionError when globalThis.WebSocket is unavailable", async () => {
    const client = new Grok({ apiKey: "server-api-key" });
    await withGlobalAsync("WebSocket", undefined, async () => {
      await expect(client.voice.realtime.connect()).rejects.toBeInstanceOf(APIConnectionError);
    });
  });
});

describe("connectRealtime (ephemeral client secret auth)", () => {
  it("authenticates via xai-client-secret subprotocol in browsers without an API key", async () => {
    await withGlobalAsync("window", { document: {} }, async () => {
      const conn = await connectRealtime({
        clientSecret: "test-placeholder",
        model: "grok-voice-latest",
        conversation_id: "conv_1",
        reasoning: { effort: "none" },
        WebSocket: MockWS,
      });

      const ws = MockWebSocket.instances[0]!;
      expect(ws.url).toBe(
        "wss://api.grok.com/v1/realtime?model=grok-voice-latest&conversation_id=conv_1&reasoning.effort=none",
      );
      expect(ws.init).toEqual(["xai-client-secret.test-placeholder"]);
      expect(conn.isOpen).toBe(true);
    });
  });

  it("accepts the ClientSecret object returned by client.voice.clientSecrets.create()", async () => {
    const conn = await connectRealtime({
      clientSecret: { value: "xai-realtime-client-secret-abc", expires_at: 1_750_000_000 },
      baseURL: "http://localhost:8080/v1/",
      WebSocket: MockWS,
    });

    const ws = MockWebSocket.instances[0]!;
    expect(ws.url).toBe("ws://localhost:8080/v1/realtime");
    expect(ws.init).toEqual(["xai-client-secret.xai-realtime-client-secret-abc"]);
    conn.close();
    await conn.closed;
  });

  it("refuses an API key in browsers and outside browsers", async () => {
    await withGlobalAsync("window", { document: {} }, async () => {
      await expect(
        connectRealtime({
          clientSecret: "sec",
          apiKey: "xai-secret-key",
          WebSocket: MockWS,
        } as unknown as Parameters<typeof connectRealtime>[0]),
      ).rejects.toThrow(/API keys cannot be used in browsers or Workers/i);
    });

    await expect(
      connectRealtime({
        clientSecret: "sec",
        apiKey: "xai-secret-key",
        WebSocket: MockWS,
      } as unknown as Parameters<typeof connectRealtime>[0]),
    ).rejects.toThrow(/connectRealtime\(\) authenticates with a clientSecret/i);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("trims whitespace around clientSecret and rejects invalid subprotocol tokens without echoing them", async () => {
    const conn = await connectRealtime({
      clientSecret: "  test_placeholder.value  ",
      WebSocket: MockWS,
    });
    expect(MockWebSocket.instances[0]?.init).toEqual([
      "xai-client-secret.test_placeholder.value",
    ]);
    conn.close();
    await conn.closed;

    for (const bad of ["", "   ", { value: "" }, null]) {
      await expect(
        connectRealtime({
          clientSecret: bad as unknown as string,
          WebSocket: MockWS,
        }),
      ).rejects.toBeInstanceOf(TypeError);
    }

    const beforeCount = MockWebSocket.instances.length;
    for (const badToken of [
      "secret with space",
      "secret,comma",
      "secret;semi",
      "secret\r\nX-Injected: 1",
      "secret\u00e9",
    ]) {
      await expect(
        connectRealtime({
          clientSecret: badToken,
          WebSocket: MockWS,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof TypeError && !err.message.includes(badToken),
      );
    }
    expect(MockWebSocket.instances).toHaveLength(beforeCount);
  });
});

describe("RealtimeConnection messaging, events, and iteration", () => {
  it("serializes typed client events and sends raw binary audio frames", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    conn.send({
      type: "session.update",
      session: {
        voice: "eve",
        instructions: "Be concise.",
        turn_detection: { type: "server_vad", idle_timeout_ms: 10_000 },
        resumption: { enabled: true },
        replace: { "Acme Mobile": "Acme Mobull" },
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            transport: "binary",
            transcription: { model: "grok-transcribe", language_hint: "en", keyterms: ["Grok"] },
          },
          output: { format: { type: "audio/pcm", rate: 24000 }, transport: "binary", speed: 1.1 },
        },
        tools: [
          { type: "web_search", allowed_domains: ["x.ai"] },
          { type: "x_search", allowed_x_handles: ["xai"] },
          { type: "file_search", vector_store_ids: ["col_1"], max_num_results: 5 },
          { type: "mcp", server_label: "docs", server_url: "https://mcp.example.com/mcp" },
          {
            type: "function",
            name: "get_weather",
            description: "Get weather",
            parameters: { type: "object", properties: { location: { type: "string" } } },
          },
        ],
      },
    });

    conn.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Hello" }],
      },
    });
    conn.send({
      type: "conversation.item.create",
      item: {
        type: "force_message",
        role: "assistant",
        interruptible: false,
        content: [{ type: "output_text", text: "This call is being recorded." }],
      },
    });
    conn.send({ type: "response.create", response: { metadata: { turn: "1" } } });

    const pcm = new Int16Array([0, 1024, -1024]);
    conn.sendAudio(pcm);
    conn.sendAudio(pcm.buffer);

    expect(ws.sent).toHaveLength(6);
    expect(JSON.parse(ws.sent[0] as string)).toMatchObject({
      type: "session.update",
      session: { voice: "eve", resumption: { enabled: true } },
    });
    expect(JSON.parse(ws.sent[2] as string)).toMatchObject({
      type: "conversation.item.create",
      item: { type: "force_message", interruptible: false },
    });
    expect(ws.sent[4]).toBe(pcm);
    expect(ws.sent[5]).toBe(pcm.buffer);

    ws.emitClose(1000, "done", true);
    expect(() => conn.send({ type: "response.create" })).toThrow(APIConnectionError);
    expect(() => conn.sendAudio(pcm)).toThrow(APIConnectionError);
  });

  it("delivers typed events, documented aliases, and unknown events as-is to on(), on('*'), and iteration", async () => {
    expect(isKnownRealtimeServerEventType("conversation.item.created")).toBe(true);
    expect(isKnownRealtimeServerEventType("response.audio.delta")).toBe(true);
    expect(isKnownRealtimeServerEventType("conversation.item.future_event")).toBe(false);

    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const deltas: Array<string> = [];
    const legacyDeltas: Array<string> = [];
    const createdItemIds: Array<string> = [];
    const allTypes: Array<string> = [];
    const futureEvents: Array<Record<string, unknown>> = [];

    const offDelta = conn.on("response.output_audio.delta", (event) => {
      deltas.push(event.delta);
      offDelta(); // unsubscribe during dispatch
    });
    const offLegacyDelta = conn.on("response.audio.delta", (event) => {
      legacyDeltas.push(event.delta);
    });
    const offItemCreated = conn.on("conversation.item.created", (event) => {
      createdItemIds.push(event.item.id);
    });
    const offAll = conn.on("*", (event) => {
      allTypes.push(event.type);
    });
    const offFuture = conn.on("conversation.item.future_event", (event) => {
      futureEvents.push(event);
    });

    ws.emitJson({
      type: "response.output_audio.delta",
      response_id: "resp_1",
      item_id: "msg_1",
      delta: "chunk1",
    });
    ws.emitJson({
      type: "response.output_audio.delta",
      response_id: "resp_1",
      item_id: "msg_1",
      delta: "chunk2",
    });
    ws.emitJson({
      type: "response.audio.delta",
      response_id: "resp_1",
      item_id: "msg_1",
      delta: "legacy1",
    });
    ws.emitJson({
      type: "conversation.item.created",
      item: {
        id: "msg_replayed",
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "prior turn" }],
      },
    });
    ws.emitJson({ type: "conversation.item.future_event", item_id: "x" });

    offDelta(); // idempotent second call
    offLegacyDelta();
    offItemCreated();
    offAll();
    offFuture();

    ws.emitJson({ type: "input_audio_buffer.cleared" });
    ws.emitClose(1000, "done", true);

    const iterated: Array<RealtimeServerEvent> = [];
    for await (const event of conn) iterated.push(event);

    expect(deltas).toEqual(["chunk1"]);
    expect(legacyDeltas).toEqual(["legacy1"]);
    expect(createdItemIds).toEqual(["msg_replayed"]);
    expect(allTypes).toEqual([
      "response.output_audio.delta",
      "response.output_audio.delta",
      "response.audio.delta",
      "conversation.item.created",
      "conversation.item.future_event",
    ]);
    expect(futureEvents).toEqual([{ type: "conversation.item.future_event", item_id: "x" }]);
    expect(iterated[4]).toEqual({ type: "conversation.item.future_event", item_id: "x" });
  });

  it('recognizes "ping" server events and delivers them to on("ping")', async () => {
    expect(isKnownRealtimeServerEventType("ping")).toBe(true);

    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const pings: Array<{ event_id?: string; timestamp?: number }> = [];
    const off = conn.on("ping", (event) => {
      pings.push({ event_id: event.event_id, timestamp: event.timestamp });
    });

    ws.emitJson({ type: "ping", event_id: "evt_ping_1", timestamp: 1_700_000_000 });
    off();
    ws.emitJson({ type: "ping", event_id: "evt_ping_2", timestamp: 1_700_000_030 });
    ws.emitClose(1000, "done", true);

    const iterated: Array<RealtimeServerEvent> = [];
    for await (const event of conn) iterated.push(event);

    expect(pings).toEqual([{ event_id: "evt_ping_1", timestamp: 1_700_000_000 }]);
    expect(iterated).toEqual([
      { type: "ping", event_id: "evt_ping_1", timestamp: 1_700_000_000 },
      { type: "ping", event_id: "evt_ping_2", timestamp: 1_700_000_030 },
    ]);
  });

  it("recognizes SIP output_audio_buffer server events and delivers them to typed listeners and iteration", async () => {
    expect(isKnownRealtimeServerEventType("output_audio_buffer.started")).toBe(true);
    expect(isKnownRealtimeServerEventType("output_audio_buffer.stopped")).toBe(true);
    expect(isKnownRealtimeServerEventType("output_audio_buffer.cleared")).toBe(true);

    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const started: Array<{ event_id?: string; response_id: string }> = [];
    const stopped: Array<{ event_id?: string; response_id: string }> = [];
    const cleared: Array<{ event_id?: string; response_id: string }> = [];
    const allTypes: Array<string> = [];

    const offStarted = conn.on("output_audio_buffer.started", (event) => {
      started.push({ event_id: event.event_id, response_id: event.response_id });
    });
    const offStopped = conn.on("output_audio_buffer.stopped", (event) => {
      stopped.push({ event_id: event.event_id, response_id: event.response_id });
    });
    const offCleared = conn.on("output_audio_buffer.cleared", (event) => {
      cleared.push({ event_id: event.event_id, response_id: event.response_id });
    });
    const offAll = conn.on("*", (event) => {
      allTypes.push(event.type);
    });

    ws.emitJson({
      event_id: "event_buf01",
      type: "output_audio_buffer.started",
      response_id: "resp_001",
    });
    ws.emitJson({
      event_id: "event_buf02",
      type: "output_audio_buffer.stopped",
      response_id: "resp_001",
    });
    ws.emitJson({
      type: "output_audio_buffer.cleared",
      response_id: "resp_002",
    });

    offStarted();
    offStopped();
    offCleared();
    offAll();

    ws.emitJson({
      event_id: "event_buf04",
      type: "output_audio_buffer.started",
      response_id: "resp_003",
    });
    ws.emitClose(1000, "done", true);

    const iterated: Array<RealtimeServerEvent> = [];
    for await (const event of conn) iterated.push(event);

    expect(started).toEqual([{ event_id: "event_buf01", response_id: "resp_001" }]);
    expect(stopped).toEqual([{ event_id: "event_buf02", response_id: "resp_001" }]);
    expect(cleared).toEqual([{ event_id: undefined, response_id: "resp_002" }]);
    expect(allTypes).toEqual([
      "output_audio_buffer.started",
      "output_audio_buffer.stopped",
      "output_audio_buffer.cleared",
    ]);
    expect(iterated).toEqual([
      {
        event_id: "event_buf01",
        type: "output_audio_buffer.started",
        response_id: "resp_001",
      },
      {
        event_id: "event_buf02",
        type: "output_audio_buffer.stopped",
        response_id: "resp_001",
      },
      {
        type: "output_audio_buffer.cleared",
        response_id: "resp_002",
      },
      {
        event_id: "event_buf04",
        type: "output_audio_buffer.started",
        response_id: "resp_003",
      },
    ]);
  });

  it("isolates listener exceptions and clears listeners on close", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const seen: Array<string> = [];
    conn.on("input_audio_buffer.cleared", () => {
      throw new Error("listener 1 failed");
    });
    conn.on("input_audio_buffer.cleared", () => {
      seen.push("typed-2");
    });
    conn.on("*", () => {
      seen.push("wildcard");
    });

    expect(() => ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "e1" })).toThrow(
      "listener 1 failed",
    );
    expect(seen).toEqual(["typed-2", "wildcard"]);

    // Event was still pushed to the async iterator despite the listener throwing.
    const iter = conn[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.done).toBe(false);
    expect(first.value?.type).toBe("input_audio_buffer.cleared");
    await iter.return?.();

    const audioSeen: Array<number> = [];
    conn.onAudio(() => {
      throw new Error("audio listener failed");
    });
    conn.onAudio((bytes) => audioSeen.push(bytes.byteLength));
    expect(() => ws.emitMessage(new Uint8Array([1, 2]))).toThrow("audio listener failed");
    expect(audioSeen).toEqual([2]);

    const errorSeen: Array<string> = [];
    conn.onError(() => {
      throw new Error("error listener failed");
    });
    conn.onError((err) => errorSeen.push(err.message));
    expect(() => ws.emitMessage("{bad")).toThrow("error listener failed");
    expect(errorSeen).toHaveLength(1);

    ws.emitClose(1000, "done", true);
    await conn.closed;

    // Registering listeners on a closed connection is a safe no-op.
    const offEvent = conn.on("error", () => {});
    const offAudio = conn.onAudio(() => {});
    const offErr = conn.onError(() => {});
    offEvent();
    offAudio();
    offErr();
  });

  it("keeps newer listeners when an unsubscribe function is called again (#65)", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const seen: Array<string> = [];
    const offFirst = conn.on("input_audio_buffer.cleared", () => seen.push("first"));
    offFirst();
    conn.on("input_audio_buffer.cleared", () => seen.push("second"));
    conn.on("input_audio_buffer.cleared", () => seen.push("third"));
    offFirst();

    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "e1" });
    expect(seen).toEqual(["second", "third"]);

    const audioSeen: Array<string> = [];
    const offAudioFirst = conn.onAudio(() => audioSeen.push("first"));
    offAudioFirst();
    conn.onAudio(() => audioSeen.push("second"));
    conn.onAudio(() => audioSeen.push("third"));
    offAudioFirst();

    ws.emitMessage(new Uint8Array([1]));
    expect(audioSeen).toEqual(["second", "third"]);
  });

  it("delivers binary audio frames to onAudio() from ArrayBuffer, ArrayBufferView, and Blob", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const chunks: Array<Array<number>> = [];
    const off = conn.onAudio((bytes) => chunks.push(Array.from(bytes)));

    const ab = new Uint8Array([1, 2, 3]).buffer;
    ws.emitMessage(ab);
    ws.emitMessage(new Uint8Array([4, 5, 6]).subarray(1));
    ws.emitMessage(new Blob([new Uint8Array([7, 8])]));

    await vi.waitFor(() => expect(chunks).toHaveLength(3));
    expect(chunks).toEqual([[1, 2, 3], [5, 6], [7, 8]]);

    off();
    ws.emitMessage(new Uint8Array([9]));
    expect(chunks).toHaveLength(3);
  });

  it("preserves Blob frame ordering and drops in-flight Blobs after close", async () => {
    const ws = new MockWebSocket("wss://api.grok.com/v1/realtime");
    ws.readyState = 1;
    const conn = new RealtimeConnection(ws, { url: ws.url });
    // Constructor sets binaryType even when constructed directly.
    expect(ws.binaryType).toBe("arraybuffer");

    const chunks: Array<Array<number>> = [];
    const errors: Array<APIError> = [];
    conn.onAudio((bytes) => chunks.push(Array.from(bytes)));
    conn.onError((err) => errors.push(err));

    const firstDeferred = Promise.withResolvers<ArrayBuffer>();
    const secondDeferred = Promise.withResolvers<ArrayBuffer>();
    const lateDeferred = Promise.withResolvers<ArrayBuffer>();
    const lateRejectDeferred = Promise.withResolvers<ArrayBuffer>();

    class ControlledBlob extends Blob {
      readonly #promise: Promise<ArrayBuffer>;
      constructor(promise: Promise<ArrayBuffer>) {
        super([]);
        this.#promise = promise;
      }
      override arrayBuffer(): Promise<ArrayBuffer> {
        return this.#promise;
      }
    }

    ws.emitMessage(new ControlledBlob(firstDeferred.promise));
    ws.emitMessage(new ControlledBlob(secondDeferred.promise));

    // Resolve the second Blob before the first: delivery must still follow arrival order.
    secondDeferred.resolve(new Uint8Array([20, 21]).buffer);
    await Promise.resolve();
    expect(chunks).toEqual([]);

    firstDeferred.resolve(new Uint8Array([10, 11]).buffer);
    await vi.waitFor(() => expect(chunks).toHaveLength(2));
    expect(chunks).toEqual([
      [10, 11],
      [20, 21],
    ]);

    // Queue Blobs that settle after close: neither audio nor error may fire after close.
    ws.emitMessage(new ControlledBlob(lateDeferred.promise));
    ws.emitMessage(new ControlledBlob(lateRejectDeferred.promise));
    ws.emitClose(1000, "done", true);
    await conn.closed;

    lateDeferred.resolve(new Uint8Array([30]).buffer);
    lateRejectDeferred.reject(new Error("late read failure"));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(chunks).toEqual([
      [10, 11],
      [20, 21],
    ]);
    expect(errors).toEqual([]);
  });

  it("delivers server error events as events without throwing", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const serverErrors: Array<string> = [];
    const protocolErrors: Array<APIError> = [];
    conn.on("error", (event) => serverErrors.push(`${event.error.code}:${event.error.message}`));
    conn.onError((err) => protocolErrors.push(err));

    ws.emitJson({
      event_id: "evt_err",
      type: "error",
      error: {
        type: "invalid_request_error",
        code: "invalid_audio_format",
        message: "Unsupported audio format",
      },
    });
    ws.emitJson({
      type: "response.done",
      response: { id: "resp_1", status: "completed" },
    });
    ws.emitClose(1000, "done", true);

    const events: Array<RealtimeServerEvent> = [];
    for await (const event of conn) events.push(event);

    expect(protocolErrors).toHaveLength(0);
    expect(serverErrors).toEqual(["invalid_audio_format:Unsupported audio format"]);
    expect(events.map((e) => e.type)).toEqual(["error", "response.done"]);
  });

  it("surfaces malformed JSON frames and invalid payloads as APIProtocolError", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const errors: Array<APIError> = [];
    const offErr = conn.onError((err) => errors.push(err));

    ws.emitMessage("{not valid json");
    await expect(async () => {
      for await (const _ of conn) {
        // should reject on first item
      }
    }).rejects.toBeInstanceOf(APIProtocolError);

    ws.emitMessage(JSON.stringify({ no_type: true }));
    await expect(async () => {
      for await (const _ of conn) {
        // should reject
      }
    }).rejects.toBeInstanceOf(APIProtocolError);

    ws.emitMessage(42);
    await expect(async () => {
      for await (const _ of conn) {
        // should reject
      }
    }).rejects.toBeInstanceOf(APIProtocolError);

    expect(errors).toHaveLength(3);
    expect(errors.every((e) => e instanceof APIProtocolError)).toBe(true);
    offErr();
  });

  it("reports post-open WebSocket transport errors to onError() and async iteration", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const errors: Array<APIError> = [];
    conn.onError((err) => errors.push(err));

    const loop = (async () => {
      for await (const _ of conn) {
        // should reject when transport error fires
      }
    })();

    ws.emitError(new Error("connection reset"));
    ws.emitClose(1006, "", false);

    await expect(loop).rejects.toSatisfy(
      (err: unknown) => err instanceof APIConnectionError && err.message === "connection reset",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(APIConnectionError);
    expect(errors[0]?.message).toBe("connection reset");

    // When nobody iterates, a post-open transport error does not trigger an unhandled rejection.
    const connNoIter = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const wsNoIter = MockWebSocket.instances[1]!;
    wsNoIter.emitError(new Error("dropped without iterator"));
    wsNoIter.emitClose(1006, "", false);
    await connNoIter.closed;
  });

  it("falls back to a non-empty message for post-open ErrorEvent with empty messages", async () => {
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const ws = MockWebSocket.instances[0]!;

    const errors: Array<APIError> = [];
    conn.onError((err) => errors.push(err));

    const loop = (async () => {
      for await (const _ of conn) {
        // should reject when transport error fires
      }
    })();

    const rawError = new TypeError("");
    ws.emitError({ type: "error", message: "", error: rawError });
    ws.emitClose(1006, "", false);

    await expect(loop).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError &&
        err.message.trim().length > 0 &&
        err.cause === rawError,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(APIConnectionError);
    expect(errors[0]?.message.trim().length).toBeGreaterThan(0);
    expect(errors[0]?.cause).toBe(rawError);
  });

  it("handles pipelined next() in FIFO order, per-iterator done flag, and non-evicted errors", async () => {
    const conn = await connectRealtime({
      clientSecret: "sec",
      maxEventBufferSize: 2,
      WebSocket: MockWS,
    });
    const ws = MockWebSocket.instances[0]!;

    // Pipelined next() resolves in FIFO order.
    const iter1 = conn[Symbol.asyncIterator]();
    const p1 = iter1.next();
    const p2 = iter1.next();
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "fifo-1" });
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "fifo-2" });
    expect((await p1).value?.event_id).toBe("fifo-1");
    expect((await p2).value?.event_id).toBe("fifo-2");

    // return() resolves all pending pipelined waiters and permanently closes iter1.
    const p3 = iter1.next();
    const p4 = iter1.next();
    await iter1.return?.();
    expect(await p3).toEqual({ value: undefined, done: true });
    expect(await p4).toEqual({ value: undefined, done: true });

    // Closed iter1 stays done and does not steal events buffered for a new iterator.
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "for-iter2" });
    expect(await iter1.next()).toEqual({ value: undefined, done: true });

    // Queued error is not evicted even when more than maxEventBufferSize events arrive after it.
    ws.emitMessage("{malformed");
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "evict-1" });
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "evict-2" });
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "evict-3" });

    const iter2 = conn[Symbol.asyncIterator]();
    await expect(iter2.next()).rejects.toBeInstanceOf(APIProtocolError);
    // After rejecting, iter2 is permanently done.
    expect(await iter2.next()).toEqual({ value: undefined, done: true });

    // Remaining non-evicted events are still readable by a subsequent iterator.
    const iter3 = conn[Symbol.asyncIterator]();
    expect((await iter3.next()).value?.event_id).toBe("evict-2");
    expect((await iter3.next()).value?.event_id).toBe("evict-3");

    // Pipelined waiters when an error arrives: first rejects, second resolves done: true.
    const e1 = iter3.next();
    const e2 = iter3.next();
    ws.emitError(new Error("transport boom"));
    await expect(e1).rejects.toBeInstanceOf(APIConnectionError);
    expect(await e2).toEqual({ value: undefined, done: true });

    ws.emitClose(1006, "", false);
    await conn.closed;
  });

  it("delivers errors even when maxEventBufferSize is 0", async () => {
    const conn = await connectRealtime({
      clientSecret: "sec",
      maxEventBufferSize: 0,
      WebSocket: MockWS,
    });
    const ws = MockWebSocket.instances[0]!;

    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "dropped-event" });
    ws.emitMessage("{bad json");
    ws.emitClose(1000, "done", true);

    await expect(async () => {
      for await (const _ of conn) {
        // should reject with APIProtocolError despite maxEventBufferSize: 0
      }
    }).rejects.toBeInstanceOf(APIProtocolError);
  });

  it("handles a pre-closed WebSocket in new RealtimeConnection() immediately", async () => {
    const ws = new MockWebSocket("wss://api.grok.com/v1/realtime");
    ws.readyState = 3;
    const conn = new RealtimeConnection(ws, { url: ws.url });
    expect(conn.isOpen).toBe(false);
    expect(conn.readyState).toBe(3);
    expect(await conn.closed).toEqual({ code: 1005, reason: "", wasClean: false });
    expect(ws.listeners.size).toBe(0);

    const events: Array<RealtimeServerEvent> = [];
    for await (const event of conn) events.push(event);
    expect(events).toEqual([]);
  });

  it("supports async iteration with live delivery, bounded buffering, early break, and close", async () => {
    const conn = await connectRealtime({
      clientSecret: "sec",
      maxEventBufferSize: 2,
      WebSocket: MockWS,
    });
    const ws = MockWebSocket.instances[0]!;

    // Emit 3 events before iteration starts; maxEventBufferSize=2 drops the oldest.
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "1" });
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "2" });
    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "3" });

    // Early break after reading the first buffered event leaves the connection open.
    const firstPass: Array<string | undefined> = [];
    for await (const event of conn) {
      firstPass.push("event_id" in event ? event.event_id : undefined);
      break;
    }
    expect(firstPass).toEqual(["2"]);
    expect(conn.isOpen).toBe(true);

    // Second pass gets remaining buffered item, then waits for live items until close.
    const secondPass: Array<string | undefined> = [];
    const loop = (async () => {
      for await (const event of conn) {
        secondPass.push("event_id" in event ? event.event_id : undefined);
      }
    })();

    // Concurrent iteration is rejected while the loop is active.
    expect(() => conn[Symbol.asyncIterator]()).toThrow(/already being iterated/i);

    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "4" });
    conn.close(1000, "finished");
    await loop;

    expect(secondPass).toEqual(["3", "4"]);
    expect(await conn.closed).toEqual({ code: 1000, reason: "finished", wasClean: true });
    expect(ws.closeCalls).toEqual([{ code: 1000, reason: "finished" }]);
    // Listeners were detached on close.
    expect(ws.listeners.get("message")?.size ?? 0).toBe(0);
    expect(ws.listeners.get("error")?.size ?? 0).toBe(0);
    expect(ws.listeners.get("close")?.size ?? 0).toBe(0);
  });

  it("supports maxEventBufferSize: 0 (no unread buffering) and close() argument variants", async () => {
    const conn = await connectRealtime({
      clientSecret: "sec",
      maxEventBufferSize: 0,
      WebSocket: MockWS,
    });
    const ws = MockWebSocket.instances[0]!;

    ws.emitJson({ type: "input_audio_buffer.cleared", event_id: "dropped" });
    conn.close(1001);
    conn.close(1000); // second close is a no-op once closed
    const info = await conn.closed;
    expect(info).toEqual({ code: 1001, reason: "", wasClean: true });

    const seen: Array<RealtimeServerEvent> = [];
    for await (const event of conn) seen.push(event);
    expect(seen).toEqual([]);
  });

  it("handles read-only binaryType and synchronous open mocks", async () => {
    MockWebSocket.readonlyBinaryType = true;
    MockWebSocket.syncOpen = true;
    const conn = await connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    expect(conn.isOpen).toBe(true);
    conn.close();
    await conn.closed;
  });
});

describe("connect failure, abort, and timeout", () => {
  it("rejects immediately when AbortSignal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort("cancelled up front");
    await expect(
      connectRealtime({ clientSecret: "sec", signal: ac.signal, WebSocket: MockWS }),
    ).rejects.toSatisfy((err: unknown) => APIError.is(err) && err instanceof AbortError);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("closes socket and rejects with AbortError when aborted mid-handshake", async () => {
    MockWebSocket.autoOpen = false;
    const ac = new AbortController();
    const pending = connectRealtime({
      clientSecret: "sec",
      signal: ac.signal,
      WebSocket: MockWS,
    });
    ac.abort();
    await expect(pending).rejects.toBeInstanceOf(AbortError);
    expect(MockWebSocket.instances[0]?.closeCalls).toHaveLength(1);
  });

  it("closes socket and rejects with TimeoutError when connect times out", async () => {
    vi.useFakeTimers();
    MockWebSocket.autoOpen = false;
    const pending = connectRealtime({
      clientSecret: "sec",
      timeout: 500,
      WebSocket: MockWS,
    });
    const assertion = expect(pending).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
    expect(MockWebSocket.instances[0]?.closeCalls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with APIConnectionError when WebSocket errors before open", async () => {
    MockWebSocket.autoOpen = false;
    const pending = connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    MockWebSocket.instances[0]!.emitError(new Error("Unexpected server response: 401"));
    await expect(pending).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError && /401/.test(err.message),
    );
  });

  it("falls back to a descriptive message for empty ErrorEvent on failed handshake", async () => {
    MockWebSocket.autoOpen = false;

    const secret = "xai-ephemeral-secret-do-not-leak";
    const secretRawError = new TypeError("");
    const secretPending = connectRealtime({
      clientSecret: secret,
      model: "grok-voice-latest",
      WebSocket: MockWS,
    });
    const secretWs = MockWebSocket.instances[0]!;
    secretWs.emitError({ type: "error", message: "", error: secretRawError });
    secretWs.emitClose(1006, "", false);

    await expect(secretPending).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof APIConnectionError)) return false;
      return (
        err.message.trim().length > 0 &&
        /API key|client secret/i.test(err.message) &&
        /model/i.test(err.message) &&
        /network/i.test(err.message) &&
        !err.message.includes(secret) &&
        err.cause === secretRawError
      );
    });

    const apiKey = "xai-server-key-do-not-leak";
    const client = new Grok({ apiKey });
    const keyRawError = new TypeError("");
    const keyPending = client.voice.realtime.connect({
      model: "grok-voice-latest",
      WebSocket: MockWS,
    });
    const keyWs = MockWebSocket.instances[1]!;
    keyWs.emitError({ type: "error", message: "", error: keyRawError });
    keyWs.emitClose(1006, "", false);

    await expect(keyPending).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof APIConnectionError)) return false;
      return (
        err.message.trim().length > 0 &&
        /API key|client secret/i.test(err.message) &&
        /model/i.test(err.message) &&
        /network/i.test(err.message) &&
        !err.message.includes(apiKey) &&
        typeof err.clientRequestId === "string" &&
        err.cause === keyRawError
      );
    });

    const bareEvent = { type: "error", message: "" };
    const barePending = connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    const bareWs = MockWebSocket.instances[2]!;
    bareWs.emitError(bareEvent);
    bareWs.emitClose(1006, "", false);

    await expect(barePending).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError &&
        err.message.trim().length > 0 &&
        err.cause === bareEvent,
    );

    const emptyErrWithEventMsg = new TypeError("");
    const msgPending = connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    MockWebSocket.instances[3]!.emitError({
      type: "error",
      message: "upgrade rejected",
      error: emptyErrWithEventMsg,
    });

    await expect(msgPending).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError &&
        err.message === "upgrade rejected" &&
        err.cause === emptyErrWithEventMsg,
    );
  });

  it("rejects with APIConnectionError when WebSocket closes before open", async () => {
    MockWebSocket.autoOpen = false;
    const pending = connectRealtime({ clientSecret: "sec", WebSocket: MockWS });
    MockWebSocket.instances[0]!.emitClose(1006, "handshake rejected", false);
    await expect(pending).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError &&
        /1006/.test(err.message) &&
        /handshake rejected/.test(err.message),
    );
  });

  it("wraps synchronous WebSocket constructor failures as APIConnectionError", async () => {
    MockWebSocket.throwOnConstruct = new Error("bad constructor call");
    await expect(
      connectRealtime({ clientSecret: "sec", WebSocket: MockWS }),
    ).rejects.toBeInstanceOf(APIConnectionError);
  });

  it("populates clientRequestId (not requestId) on server connect abort and constructor errors", async () => {
    const client = new Grok({ apiKey: "server-api-key" });

    const preAborted = new AbortController();
    preAborted.abort("cancelled before connect");
    await expect(
      client.voice.realtime.connect({ signal: preAborted.signal, WebSocket: MockWS }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AbortError &&
        err.requestId === null &&
        typeof err.clientRequestId === "string" &&
        /^[0-9a-f-]{36}$/i.test(err.clientRequestId),
    );

    MockWebSocket.autoOpen = false;
    const midAbort = new AbortController();
    const pending = client.voice.realtime.connect({ signal: midAbort.signal, WebSocket: MockWS });
    midAbort.abort("cancelled mid-handshake");
    await expect(pending).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AbortError &&
        err.requestId === null &&
        typeof err.clientRequestId === "string" &&
        /^[0-9a-f-]{36}$/i.test(err.clientRequestId),
    );

    MockWebSocket.throwOnConstruct = new Error("ctor boom");
    await expect(
      client.voice.realtime.connect({ WebSocket: MockWS }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError &&
        err.requestId === null &&
        typeof err.clientRequestId === "string" &&
        /^[0-9a-f-]{36}$/i.test(err.clientRequestId),
    );
  });

  it("rejects immediately when WebSocket is already CLOSING or CLOSED on construct", async () => {
    for (const state of [2, 3]) {
      MockWebSocket.initialReadyState = state;
      await expect(
        connectRealtime({ clientSecret: "sec", WebSocket: MockWS }),
      ).rejects.toBeInstanceOf(APIConnectionError);
    }
  });

  it("does not crash on EventEmitter-based WebSockets (ws) during abort, timeout, or pre-open error", async () => {
    // Abort during CONNECTING
    const ac = new AbortController();
    const aborted = connectRealtime({
      clientSecret: "sec",
      signal: ac.signal,
      WebSocket: WsLikeWS,
    });
    ac.abort();
    await expect(aborted).rejects.toBeInstanceOf(AbortError);
    await Promise.resolve();
    expect(WsLikeWebSocket.instances[0]?.listenerCount("error")).toBe(0);
    expect(WsLikeWebSocket.instances[0]?.listenerCount("close")).toBe(0);

    // Timeout during CONNECTING
    vi.useFakeTimers();
    const timedOut = connectRealtime({
      clientSecret: "sec",
      timeout: 100,
      WebSocket: WsLikeWS,
    });
    const assertTimeout = expect(timedOut).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await assertTimeout;
    vi.useRealTimers();
    await Promise.resolve();
    expect(WsLikeWebSocket.instances[1]?.listenerCount("error")).toBe(0);

    // Pre-open error event
    const errored = connectRealtime({
      clientSecret: "sec",
      WebSocket: WsLikeWS,
    });
    WsLikeWebSocket.instances[2]!.emit("error", { message: "handshake 401" });
    await expect(errored).rejects.toBeInstanceOf(APIConnectionError);
    await Promise.resolve();
    expect(WsLikeWebSocket.instances[2]?.listenerCount("error")).toBe(0);
  });
});

describe("Node 22 built-in WebSocket upgrade integration", () => {
  async function startUpgradeServer(
    onUpgrade: (req: IncomingMessage) => void,
    firstMessage?: unknown,
  ): Promise<string> {
    const server = createServer();
    servers.add(server);
    server.on("upgrade", (req, socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.resume();
      onUpgrade(req);
      const key = req.headers["sec-websocket-key"];
      const accept = createHash("sha1")
        .update(`${key ?? ""}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      const protocol = req.headers["sec-websocket-protocol"]?.split(",")[0]?.trim();
      const lines = [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
      ];
      if (protocol) lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      setTimeout(() => {
        if (socket.destroyed) return;
        if (firstMessage !== undefined) {
          socket.write(encodeServerTextFrame(JSON.stringify(firstMessage)));
        }
        socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8])); // close 1000
        socket.end();
      }, 10);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind TCP");
    return `http://127.0.0.1:${address.port}/v1`;
  }

  it("sends Authorization and custom headers using Node's native globalThis.WebSocket", async () => {
    let seenUrl = "";
    let seenHeaders: IncomingMessage["headers"] = {};
    const baseURL = await startUpgradeServer(
      (req) => {
        seenUrl = req.url ?? "";
        seenHeaders = req.headers;
      },
      {
        event_id: "evt_1",
        type: "session.created",
        session: { id: "sess_1", type: "realtime", object: "realtime.session", model: "grok-voice-latest" },
      },
    );

    const client = new Grok({
      apiKey: "native-node-key",
      baseURL,
      defaultHeaders: { "x-custom-default": "ok" },
    });
    const conn = await client.voice.realtime.connect({
      model: "grok-voice-latest",
      reasoning: { effort: "none" },
    });

    const events: Array<RealtimeServerEvent> = [];
    for await (const event of conn) events.push(event);
    const closed = await conn.closed;

    expect(seenUrl).toBe("/v1/realtime?model=grok-voice-latest&reasoning.effort=none");
    expect(seenHeaders.authorization).toBe("Bearer native-node-key");
    expect(seenHeaders["x-custom-default"]).toBe("ok");
    expect(seenHeaders["x-client-request-id"]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("session.created");
    expect(closed.code).toBe(1000);
  });

  it("sends xai-client-secret subprotocol using native globalThis.WebSocket", async () => {
    let seenProtocol: string | undefined;
    let seenAuth: string | undefined;
    const baseURL = await startUpgradeServer((req) => {
      seenProtocol = req.headers["sec-websocket-protocol"];
      seenAuth = req.headers.authorization;
    });

    const conn = await connectRealtime({
      clientSecret: "ephemeral-tok",
      baseURL,
      model: "grok-voice-latest",
    });
    await conn.closed;

    expect(seenProtocol).toBe("xai-client-secret.ephemeral-tok");
    expect(seenAuth).toBeUndefined();
  });

  it("rejects with a non-empty APIConnectionError when the server rejects upgrade with HTTP 400", async () => {
    const server = createServer();
    servers.add(server);
    server.on("upgrade", (_req, socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      socket.resume();
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind TCP");
    const baseURL = `http://127.0.0.1:${address.port}/v1`;

    const secret = "invalid-ephemeral-tok";
    await expect(
      connectRealtime({
        clientSecret: secret,
        baseURL,
        model: "grok-voice-latest",
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof APIConnectionError &&
        err.message.trim().length > 0 &&
        !err.message.includes(secret),
    );
  });
});
