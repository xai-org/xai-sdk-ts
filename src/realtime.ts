import {
  CLIENT_REQUEST_ID_HEADER,
  DEFAULT_BASE_URL,
  MAX_TIMEOUT_MS,
  SDK_USER_AGENT,
} from "./constants.js";
import { apiKeyFor } from "./credentials.js";
import { assertNodeVersion, isBrowser, isNode, sdkLanguage } from "./env.js";
import {
  APIConnectionError,
  APIError,
  APIProtocolError,
  TimeoutError,
  errorFromAbort,
  errorFromUnknown,
  withClientRequestId,
} from "./errors.js";
import { joinURL } from "./http.js";
import { SDK_VERSION } from "./version.js";
import type { SpaceXSI } from "./client.js";
import type { RequestHeaders } from "./types.js";
import type {
  ConnectRealtimeOptions,
  RealtimeClientEvent,
  RealtimeCloseInfo,
  RealtimeConnectOptions,
  RealtimeReasoningConfig,
  RealtimeServerEvent,
  RealtimeServerEventOf,
  RealtimeUnknownServerEvent,
  RealtimeWebSocket,
  RealtimeWebSocketConstructor,
} from "./realtime-types.js";

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const WS_CLOSING = 2;
const WS_CLOSED = 3;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_EVENT_BUFFER_SIZE = 1_000;
const CLIENT_SECRET_PROTOCOL_PREFIX = "xai-client-secret.";
// RFC 6455 subprotocol names must use RFC 7230 HTTP token characters.
const WS_PROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const DEFAULT_CONNECT_ERROR_MESSAGE =
  "Realtime WebSocket connection failed before opening; check your API key or client secret, model, and network access";
const DEFAULT_TRANSPORT_ERROR_MESSAGE = "WebSocket connection error";

export const KNOWN_REALTIME_SERVER_EVENT_TYPES = [
  "session.created",
  "conversation.created",
  "session.updated",
  "input_audio_buffer.speech_started",
  "input_audio_buffer.speech_stopped",
  "input_audio_buffer.committed",
  "input_audio_buffer.timeout_triggered",
  "input_audio_buffer.cleared",
  "conversation.item.deleted",
  "conversation.item.added",
  "conversation.item.created",
  "conversation.item.truncated",
  "conversation.item.input_audio_transcription.completed",
  "conversation.item.input_audio_transcription.updated",
  "input_audio_buffer.dtmf_event_received",
  "response.created",
  "response.output_item.added",
  "response.output_item.done",
  "response.content_part.added",
  "response.content_part.done",
  "response.output_audio_transcript.delta",
  "response.output_audio_transcript.done",
  "response.output_audio.delta",
  "response.audio.delta",
  "response.output_audio.done",
  "output_audio_buffer.started",
  "output_audio_buffer.stopped",
  "output_audio_buffer.cleared",
  "response.text.delta",
  "response.output_text.delta",
  "response.function_call_arguments.delta",
  "response.function_call_arguments.done",
  "mcp_list_tools.in_progress",
  "mcp_list_tools.completed",
  "mcp_list_tools.failed",
  "response.mcp_call_arguments.delta",
  "response.mcp_call_arguments.done",
  "response.mcp_call.in_progress",
  "response.mcp_call.completed",
  "response.mcp_call.failed",
  "response.done",
  "ping",
  "error",
] as const;

export type KnownRealtimeServerEventType = (typeof KNOWN_REALTIME_SERVER_EVENT_TYPES)[number];

const KNOWN_SERVER_EVENT_SET = new Set<string>(KNOWN_REALTIME_SERVER_EVENT_TYPES);

export function isKnownRealtimeServerEventType(type: string): type is KnownRealtimeServerEventType {
  return KNOWN_SERVER_EVENT_SET.has(type);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function limitMs(ms: number): number {
  return ms > 0 ? Math.min(ms, MAX_TIMEOUT_MS) : MAX_TIMEOUT_MS;
}

function unrefTimer(timer: ReturnType<typeof setTimeout> | null | undefined): void {
  (timer as { unref?: () => void } | null | undefined)?.unref?.();
}

function attachClientRequestId<T>(err: T, clientRequestId: string | null): T {
  return clientRequestId !== null ? withClientRequestId(err, clientRequestId) : err;
}

function invokeListeners<T>(
  listeners: Iterable<(arg: T) => void>,
  arg: T,
  prior?: { error: unknown },
): { error: unknown } | undefined {
  let caught = prior;
  for (const listener of Array.from(listeners)) {
    try {
      listener(arg);
    } catch (error) {
      if (!caught) caught = { error };
    }
  }
  return caught;
}

function safeClose(ws: RealtimeWebSocket): void {
  if (ws.readyState === WS_CLOSED) return;
  // EventEmitter-based WebSockets (such as `ws`) emit an uncaught "error" if closed
  // mid-handshake with no error listener attached. Keep a no-op handler until close.
  const noopError = () => {};
  const detach = () => {
    try {
      ws.removeEventListener("error", noopError);
    } catch {
      // ignore cleanup errors during teardown
    }
    try {
      ws.removeEventListener("close", detach);
    } catch {
      // ignore cleanup errors during teardown
    }
  };
  try {
    ws.addEventListener("error", noopError);
    ws.addEventListener("close", detach);
  } catch {
    // ignore if socket does not accept listeners during teardown
  }
  try {
    if (ws.readyState === WS_CONNECTING || ws.readyState === WS_OPEN) {
      ws.close();
    }
  } catch {
    detach();
  }
}

function nonEmptyMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function connectionErrorFromEvent(
  event: unknown,
  clientRequestId: string | null,
  fallbackMessage: string,
): APIError {
  if (isRecord(event)) {
    if (APIError.is(event.error)) return event.error;
    const cause = event.error ?? event;
    const errorMessage = isRecord(event.error) ? nonEmptyMessage(event.error.message) : null;
    const message = errorMessage ?? nonEmptyMessage(event.message) ?? fallbackMessage;
    return new APIConnectionError(message, { clientRequestId, cause });
  }
  return new APIConnectionError(fallbackMessage, { clientRequestId, cause: event });
}

function closeInfoFromEvent(event: unknown): RealtimeCloseInfo {
  if (isRecord(event)) {
    return {
      code: typeof event.code === "number" ? event.code : 1005,
      reason: typeof event.reason === "string" ? event.reason : "",
      wasClean: typeof event.wasClean === "boolean" ? event.wasClean : false,
    };
  }
  return { code: 1005, reason: "", wasClean: false };
}

type RealtimeURLQuery = {
  model?: string;
  call_id?: string;
  conversation_id?: string;
  reasoning?: RealtimeReasoningConfig;
};

/** Builds a `wss:` or `ws:` `/realtime` URL from an HTTP(S) or WS(S) API base URL and query options. */
export function buildRealtimeURL(baseURL: string, query: RealtimeURLQuery = {}): string {
  const url = new URL(joinURL(baseURL, "/realtime"));
  if (url.protocol === "https:") {
    url.protocol = "wss:";
  } else if (url.protocol === "http:") {
    url.protocol = "ws:";
  } else if (url.protocol !== "wss:" && url.protocol !== "ws:") {
    throw new TypeError(`Unsupported realtime URL protocol: ${url.protocol}`);
  }
  if (query.model !== undefined) url.searchParams.set("model", query.model);
  if (query.call_id !== undefined) url.searchParams.set("call_id", query.call_id);
  if (query.conversation_id !== undefined) {
    url.searchParams.set("conversation_id", query.conversation_id);
  }
  if (query.reasoning?.effort !== undefined) {
    url.searchParams.set("reasoning.effort", query.reasoning.effort);
  }
  return url.toString();
}

function resolveWebSocket(custom?: RealtimeWebSocketConstructor): RealtimeWebSocketConstructor {
  const impl = custom ?? (globalThis as { WebSocket?: RealtimeWebSocketConstructor }).WebSocket;
  if (typeof impl !== "function") {
    throw new APIConnectionError(
      "SpaceXSI: globalThis.WebSocket is unavailable; use Node.js 22.13 or later, or pass a WebSocket constructor option",
    );
  }
  return impl;
}

function buildServerHeaders(
  client: SpaceXSI,
  extraHeaders: RequestHeaders | undefined,
): { headers: Record<string, string>; clientRequestId: string } {
  const headers = new Headers(client.defaultHeaders);
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  }
  const clientRequestId = headers.get(CLIENT_REQUEST_ID_HEADER) ?? crypto.randomUUID();
  if (!headers.has("authorization")) {
    headers.set("authorization", `Bearer ${apiKeyFor(client)}`);
  }
  if (isNode() && !headers.has("user-agent")) {
    headers.set("user-agent", SDK_USER_AGENT);
  }
  headers.set(CLIENT_REQUEST_ID_HEADER, clientRequestId);
  headers.set("xai-sdk-version", `typescript/${SDK_VERSION}`);
  headers.set("xai-sdk-language", sdkLanguage());
  return { headers: Object.fromEntries(headers.entries()), clientRequestId };
}

type QueueItem =
  | { kind: "event"; event: RealtimeServerEvent }
  | { kind: "error"; error: APIError };

type IteratorWaiter = {
  resolve: (result: IteratorResult<RealtimeServerEvent>) => void;
  reject: (error: unknown) => void;
};

/**
 * Active WebSocket connection to the Grok Realtime Speech to Speech API.
 *
 * Consume typed server events either through `on()` listeners or by iterating the connection with
 * `for await (const event of connection)`. Binary audio frames (when `audio.output.transport` is
 * `"binary"`) are delivered to `onAudio()` listeners rather than the JSON event stream.
 */
export class RealtimeConnection implements AsyncIterable<RealtimeServerEvent> {
  readonly url: string;
  /** Resolves with `{ code, reason, wasClean }` once the WebSocket closes. */
  readonly closed: Promise<RealtimeCloseInfo>;

  #ws: RealtimeWebSocket;
  #clientRequestId: string | null;
  #maxEventBufferSize: number;
  #eventListeners = new Map<string, Set<(event: RealtimeServerEvent) => void>>();
  #wildcardListeners = new Set<(event: RealtimeServerEvent) => void>();
  #audioListeners = new Set<(audio: Uint8Array) => void>();
  #errorListeners = new Set<(error: APIError) => void>();
  #isClosed = false;
  #closedDeferred = Promise.withResolvers<RealtimeCloseInfo>();
  #queue: Array<QueueItem> = [];
  #eventCount = 0;
  #waiters: Array<IteratorWaiter> = [];
  #iterating = false;
  #finishActiveIterator: (() => void) | null = null;
  #blobChain: Promise<void> = Promise.resolve();

  #onMessageBound: (event: unknown) => void;
  #onErrorBound: (event: unknown) => void;
  #onCloseBound: (event: unknown) => void;

  constructor(
    ws: RealtimeWebSocket,
    init: {
      url: string;
      maxEventBufferSize?: number;
      clientRequestId?: string | null;
    },
  ) {
    this.#ws = ws;
    this.url = init.url;
    this.#clientRequestId = init.clientRequestId ?? null;
    const rawLimit = init.maxEventBufferSize;
    this.#maxEventBufferSize =
      typeof rawLimit === "number" && Number.isFinite(rawLimit)
        ? Math.max(0, Math.floor(rawLimit))
        : DEFAULT_MAX_EVENT_BUFFER_SIZE;
    this.closed = this.#closedDeferred.promise;

    this.#onMessageBound = (event: unknown) => this.#handleMessage(event);
    this.#onErrorBound = (event: unknown) => this.#handleSocketError(event);
    this.#onCloseBound = (event: unknown) => this.#handleClose(event);

    if (ws.readyState === WS_CLOSED) {
      this.#isClosed = true;
      this.#closedDeferred.resolve({ code: 1005, reason: "", wasClean: false });
      return;
    }

    try {
      ws.binaryType = "arraybuffer";
    } catch {
      // ignore if a custom WebSocket mock exposes a read-only binaryType
    }

    ws.addEventListener("message", this.#onMessageBound);
    ws.addEventListener("error", this.#onErrorBound);
    ws.addEventListener("close", this.#onCloseBound);
  }

  /** Current WebSocket readyState (0 CONNECTING, 1 OPEN, 2 CLOSING, 3 CLOSED). */
  get readyState(): number {
    return this.#ws.readyState;
  }

  /** True while the underlying WebSocket is open. */
  get isOpen(): boolean {
    return !this.#isClosed && this.#ws.readyState === WS_OPEN;
  }

  /** Send a typed JSON client event over the WebSocket. */
  send(event: RealtimeClientEvent): void {
    if (!this.isOpen) {
      throw new APIConnectionError("Cannot send event: WebSocket is not open", {
        clientRequestId: this.#clientRequestId,
      });
    }
    this.#ws.send(JSON.stringify(event));
  }

  /** Send raw audio codec bytes as a binary WebSocket frame (for `audio.input.transport: "binary"`). */
  sendAudio(data: ArrayBuffer | ArrayBufferView): void {
    if (!this.isOpen) {
      throw new APIConnectionError("Cannot send audio: WebSocket is not open", {
        clientRequestId: this.#clientRequestId,
      });
    }
    this.#ws.send(data);
  }

  /** Subscribe to a specific documented server event type. Returns an unsubscribe function. */
  on<K extends RealtimeServerEvent["type"]>(
    type: K,
    handler: (event: RealtimeServerEventOf<K>) => void,
  ): () => void;
  /**
   * Subscribe to all server events. Returns an unsubscribe function.
   *
   * Events with other `type` strings can appear at runtime for forward compatibility, so a
   * `default` branch should handle unrecognized events.
   */
  on(type: "*", handler: (event: RealtimeServerEvent) => void): () => void;
  /**
   * Subscribe to an unrecognized server event type for forward compatibility.
   * Events are delivered as-is as `RealtimeUnknownServerEvent`. Returns an unsubscribe function.
   */
  on(type: string & {}, handler: (event: RealtimeUnknownServerEvent) => void): () => void;
  on(type: string, handler: (event: never) => void): () => void {
    if (this.#isClosed) return () => {};
    const fn = handler as (event: RealtimeServerEvent) => void;
    if (type === "*") {
      this.#wildcardListeners.add(fn);
      return () => {
        this.#wildcardListeners.delete(fn);
      };
    }
    let set = this.#eventListeners.get(type);
    if (!set) {
      set = new Set();
      this.#eventListeners.set(type, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      // A later on() may have replaced an emptied set; only remove the entry this closure owns.
      if (set.size === 0 && this.#eventListeners.get(type) === set) this.#eventListeners.delete(type);
    };
  }

  /** Subscribe to incoming binary audio frames (when `audio.output.transport` is `"binary"`). Returns an unsubscribe function. */
  onAudio(handler: (audio: Uint8Array) => void): () => void {
    if (this.#isClosed) return () => {};
    this.#audioListeners.add(handler);
    return () => {
      this.#audioListeners.delete(handler);
    };
  }

  /**
   * Subscribe to client-side protocol errors (such as malformed JSON frames) and post-open WebSocket
   * transport errors. Server `"error"` events are delivered through `on("error", ...)` instead.
   */
  onError(handler: (error: APIError) => void): () => void {
    if (this.#isClosed) return () => {};
    this.#errorListeners.add(handler);
    return () => {
      this.#errorListeners.delete(handler);
    };
  }

  /** Initiate closing the WebSocket connection. Await `connection.closed` for the close handshake result. */
  close(code?: number, reason?: string): void {
    if (this.#isClosed) return;
    if (this.#ws.readyState === WS_CONNECTING || this.#ws.readyState === WS_OPEN) {
      if (code !== undefined && reason !== undefined) {
        this.#ws.close(code, reason);
      } else if (code !== undefined) {
        this.#ws.close(code);
      } else {
        this.#ws.close();
      }
    }
  }

  /**
   * Iterates typed server events until the WebSocket closes.
   *
   * Events that arrive while no iterator is waiting are buffered up to `maxEventBufferSize`
   * (default 1000). When the buffer is full, the oldest unread event is dropped so memory stays
   * bounded even when consuming only through `on()` callbacks.
   *
   * For forward compatibility, events with other `type` strings can appear at runtime, so a
   * `default` branch should handle unrecognized events.
   *
   * Server `"error"` events are yielded as normal events because they are usually recoverable.
   * Malformed JSON frames and post-open WebSocket transport errors reject the iterator.
   */
  [Symbol.asyncIterator](): AsyncIterableIterator<RealtimeServerEvent> {
    if (this.#iterating) {
      throw new Error("RealtimeConnection is already being iterated");
    }
    this.#iterating = true;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      this.#iterating = false;
      this.#finishActiveIterator = null;
    };

    this.#finishActiveIterator = finish;

    const iterator: AsyncIterableIterator<RealtimeServerEvent> = {
      next: () => {
        if (done) {
          return Promise.resolve({ value: undefined, done: true });
        }
        if (this.#queue.length > 0) {
          const item = this.#queue.shift()!;
          if (item.kind === "error") {
            finish();
            this.#resolveAllWaitersDone();
            return Promise.reject(item.error);
          }
          this.#eventCount--;
          return Promise.resolve({ value: item.event, done: false });
        }
        if (this.#isClosed) {
          finish();
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<RealtimeServerEvent>>((resolve, reject) => {
          this.#waiters.push({ resolve, reject });
        });
      },
      return: () => {
        if (!done) {
          finish();
          this.#resolveAllWaitersDone();
        }
        return Promise.resolve({ value: undefined, done: true });
      },
      [Symbol.asyncIterator]() {
        return iterator;
      },
    };

    return iterator;
  }

  #handleMessage(rawEvent: unknown): void {
    const data = isRecord(rawEvent) && "data" in rawEvent ? rawEvent.data : rawEvent;
    if (typeof data === "string") {
      this.#handleTextFrame(data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.#emitAudio(new Uint8Array(data));
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.#emitAudio(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      return;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      const read = data.arrayBuffer();
      // Attach a no-op rejection handler so an early failure before the chain reaches this link
      // does not trigger an unhandled rejection.
      read.catch(() => {});
      const next = this.#blobChain.then(async () => {
        if (this.#isClosed) return;
        let buf: ArrayBuffer;
        try {
          buf = await read;
        } catch (cause) {
          if (this.#isClosed) return;
          this.#emitProtocolError(
            new APIProtocolError("Failed to read binary WebSocket message", {
              clientRequestId: this.#clientRequestId,
              cause,
            }),
          );
          return;
        }
        if (this.#isClosed) return;
        this.#emitAudio(new Uint8Array(buf));
      });
      this.#blobChain = next.catch(() => {});
      return;
    }
    this.#emitProtocolError(
      new APIProtocolError("Unexpected WebSocket message payload", {
        clientRequestId: this.#clientRequestId,
        body: data,
      }),
    );
  }

  #handleTextFrame(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      this.#emitProtocolError(
        new APIProtocolError("Malformed JSON in realtime WebSocket frame", {
          clientRequestId: this.#clientRequestId,
          body: text,
          cause,
        }),
      );
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      this.#emitProtocolError(
        new APIProtocolError("Realtime WebSocket frame must be a JSON object with a string type", {
          clientRequestId: this.#clientRequestId,
          body: parsed,
        }),
      );
      return;
    }
    const event = parsed as RealtimeServerEvent;
    this.#pushToIterator({ kind: "event", event });

    let caught: { error: unknown } | undefined;
    const typed = this.#eventListeners.get(event.type);
    if (typed) {
      caught = invokeListeners(typed, event, caught);
    }
    caught = invokeListeners(this.#wildcardListeners, event, caught);
    if (caught) throw caught.error;
  }

  #emitAudio(bytes: Uint8Array): void {
    const caught = invokeListeners(this.#audioListeners, bytes);
    if (caught) throw caught.error;
  }

  #emitProtocolError(error: APIProtocolError): void {
    this.#pushToIterator({ kind: "error", error });
    const caught = invokeListeners(this.#errorListeners, error);
    if (caught) throw caught.error;
  }

  #handleSocketError(rawEvent: unknown): void {
    if (this.#isClosed) return;
    const error = connectionErrorFromEvent(
      rawEvent,
      this.#clientRequestId,
      DEFAULT_TRANSPORT_ERROR_MESSAGE,
    );
    this.#pushToIterator({ kind: "error", error });
    const caught = invokeListeners(this.#errorListeners, error);
    if (caught) throw caught.error;
  }

  #handleClose(rawEvent: unknown): void {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.#ws.removeEventListener("message", this.#onMessageBound);
    this.#ws.removeEventListener("error", this.#onErrorBound);
    this.#ws.removeEventListener("close", this.#onCloseBound);
    this.#eventListeners.clear();
    this.#wildcardListeners.clear();
    this.#audioListeners.clear();
    this.#errorListeners.clear();

    const info = closeInfoFromEvent(rawEvent);
    this.#closedDeferred.resolve(info);

    if (this.#waiters.length > 0) {
      this.#finishActiveIterator?.();
      this.#resolveAllWaitersDone();
    }
  }

  #resolveAllWaitersDone(): void {
    const waiters = this.#waiters.splice(0);
    for (const waiter of waiters) {
      waiter.resolve({ value: undefined, done: true });
    }
  }

  #pushToIterator(item: QueueItem): void {
    if (this.#waiters.length > 0) {
      const waiter = this.#waiters.shift()!;
      if (item.kind === "error") {
        this.#finishActiveIterator?.();
        this.#resolveAllWaitersDone();
        waiter.reject(item.error);
      } else {
        waiter.resolve({ value: item.event, done: false });
      }
      return;
    }
    if (item.kind === "error") {
      this.#queue.push(item);
      return;
    }
    if (this.#maxEventBufferSize <= 0) return;
    if (this.#eventCount >= this.#maxEventBufferSize) {
      const idx = this.#queue.findIndex((queued) => queued.kind === "event");
      if (idx !== -1) {
        this.#queue.splice(idx, 1);
        this.#eventCount--;
      }
    }
    this.#queue.push(item);
    this.#eventCount++;
  }
}

type OpenWebSocketInit = {
  url: string;
  WebSocketImpl: RealtimeWebSocketConstructor;
  signal?: AbortSignal;
  timeout?: number;
  maxEventBufferSize?: number;
  clientRequestId: string | null;
} & (
  | { protocols: Array<string>; headers?: never }
  | { headers: Record<string, string>; protocols?: never }
);

async function openWebSocket(init: OpenWebSocketInit): Promise<RealtimeConnection> {
  const {
    url,
    WebSocketImpl,
    protocols,
    headers,
    signal,
    timeout = DEFAULT_CONNECT_TIMEOUT_MS,
    maxEventBufferSize,
    clientRequestId,
  } = init;

  if (signal?.aborted) {
    throw attachClientRequestId(errorFromAbort(signal, null), clientRequestId);
  }

  let ws: RealtimeWebSocket;
  try {
    if (protocols !== undefined) {
      ws = new (WebSocketImpl as new (
        url: string,
        protocols?: Array<string>,
      ) => RealtimeWebSocket)(url, protocols);
    } else {
      // Node.js 22.13+ built-in undici WebSocket and the `ws` package both accept
      // `{ headers }` as the second constructor argument for custom upgrade headers.
      ws = new (WebSocketImpl as new (
        url: string,
        options?: { headers?: Record<string, string> },
      ) => RealtimeWebSocket)(url, { headers });
    }
    try {
      ws.binaryType = "arraybuffer";
    } catch {
      // ignore if a custom WebSocket mock exposes a read-only binaryType
    }
  } catch (err) {
    throw attachClientRequestId(errorFromUnknown(err, null), clientRequestId);
  }

  return await new Promise<RealtimeConnection>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
      ws.removeEventListener("close", onClose);
    };

    const onOpen = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(
        new RealtimeConnection(ws, {
          url,
          maxEventBufferSize,
          clientRequestId,
        }),
      );
    };

    const onError = (event: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      safeClose(ws);
      reject(connectionErrorFromEvent(event, clientRequestId, DEFAULT_CONNECT_ERROR_MESSAGE));
    };

    const onClose = (event: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      const info = closeInfoFromEvent(event);
      const detail = info.reason ? `: ${info.reason}` : "";
      reject(
        new APIConnectionError(
          `WebSocket closed before opening (code ${info.code}${detail})`,
          { clientRequestId },
        ),
      );
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      safeClose(ws);
      reject(attachClientRequestId(errorFromAbort(signal!, null), clientRequestId));
    };

    ws.addEventListener("open", onOpen);
    ws.addEventListener("error", onError);
    ws.addEventListener("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      safeClose(ws);
      reject(new TimeoutError("WebSocket connection timed out", { clientRequestId }));
    }, limitMs(timeout));
    unrefTimer(timer);

    if (ws.readyState === WS_OPEN) {
      onOpen();
    } else if (ws.readyState >= WS_CLOSING) {
      const closing = ws.readyState === WS_CLOSING;
      onClose({});
      if (closing) safeClose(ws);
    }
  });
}

/**
 * Server-side realtime connection helper used by `client.voice.realtime.connect()`.
 * Authenticates with the client's API key via the `Authorization: Bearer` upgrade header.
 */
export async function connectRealtimeServer(
  client: SpaceXSI,
  options: RealtimeConnectOptions = {},
): Promise<RealtimeConnection> {
  if (isBrowser()) {
    throw new Error(
      "SpaceXSI: client.voice.realtime.connect() cannot authenticate with an API key in browsers or Workers; " +
        "mint an ephemeral token on your server with client.voice.clientSecrets.create() and call connectRealtime({ clientSecret })",
    );
  }
  const WebSocketImpl = resolveWebSocket(options.WebSocket);
  const url = buildRealtimeURL(client.baseURL, {
    model: options.model,
    call_id: options.call_id,
    conversation_id: options.conversation_id,
    reasoning: options.reasoning,
  });
  const { headers, clientRequestId } = buildServerHeaders(client, options.headers);
  return await openWebSocket({
    url,
    WebSocketImpl,
    headers,
    signal: options.signal,
    timeout: options.timeout,
    maxEventBufferSize: options.maxEventBufferSize,
    clientRequestId,
  });
}

/**
 * Connect to the Grok Realtime Speech to Speech WebSocket using an ephemeral client secret.
 *
 * Works in browsers, Workers, and Node.js without needing an API key or `dangerouslyAllowBrowser`.
 * Authenticates via the `xai-client-secret.<value>` WebSocket subprotocol.
 */
export async function connectRealtime(
  options: ConnectRealtimeOptions,
): Promise<RealtimeConnection> {
  assertNodeVersion();
  if ("apiKey" in options && (options as { apiKey?: unknown }).apiKey !== undefined) {
    if (isBrowser()) {
      throw new Error(
        "SpaceXSI: API keys cannot be used in browsers or Workers; " +
          "authenticate with a clientSecret from client.voice.clientSecrets.create()",
      );
    }
    throw new Error(
      "SpaceXSI: connectRealtime() authenticates with a clientSecret; " +
        "use client.voice.realtime.connect() to authenticate with an API key",
    );
  }
  const rawSecret =
    typeof options.clientSecret === "string"
      ? options.clientSecret
      : options.clientSecret?.value;
  if (typeof rawSecret !== "string") {
    throw new TypeError(
      "SpaceXSI: clientSecret must be a non-empty string or a ClientSecret object",
    );
  }
  const secret = rawSecret.trim();
  if (secret.length === 0) {
    throw new TypeError(
      "SpaceXSI: clientSecret must be a non-empty string or a ClientSecret object",
    );
  }
  if (!WS_PROTOCOL_TOKEN_RE.test(secret)) {
    throw new TypeError(
      "SpaceXSI: clientSecret contains characters that are not valid in a WebSocket subprotocol",
    );
  }
  const WebSocketImpl = resolveWebSocket(options.WebSocket);
  const baseURL = (options.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const url = buildRealtimeURL(baseURL, {
    model: options.model,
    conversation_id: options.conversation_id,
    reasoning: options.reasoning,
  });
  return await openWebSocket({
    url,
    WebSocketImpl,
    protocols: [`${CLIENT_SECRET_PROTOCOL_PREFIX}${secret}`],
    signal: options.signal,
    timeout: options.timeout,
    maxEventBufferSize: options.maxEventBufferSize,
    clientRequestId: null,
  });
}
