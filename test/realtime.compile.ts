import type { KnownRealtimeServerEventType } from "../src/realtime.js";
import type {
  ConnectRealtimeOptions,
  Grok,
  RealtimeClientEvent,
  RealtimeClientEventOf,
  RealtimeCloseInfo,
  RealtimeConnectOptions,
  RealtimeConnection,
  RealtimeConversationItemCreatedEvent,
  RealtimeFunctionCallArgumentsDoneEvent,
  RealtimeResponseAudioDeltaEvent,
  RealtimeResponseCreatedEvent,
  RealtimeResponseDoneEvent,
  RealtimeResponseOutputAudioDeltaEvent,
  RealtimeResponseOutputItemDoneEvent,
  RealtimeServerEvent,
  RealtimeServerEventOf,
  RealtimeSession,
  RealtimeSessionConfig,
  RealtimeTool,
  RealtimeUnknownServerEvent,
} from "../src/index.js";

type Assert<T extends true> = T;
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export type AllKnownServerEventsRegistered = Assert<
  Equals<KnownRealtimeServerEventType, RealtimeServerEvent["type"]>
>;

export type LookupResponseDone = Assert<
  Equals<RealtimeServerEventOf<"response.done">, RealtimeResponseDoneEvent>
>;
export type LookupAudioDelta = Assert<
  Equals<
    RealtimeServerEventOf<"response.output_audio.delta">,
    RealtimeResponseOutputAudioDeltaEvent
  >
>;
export type LookupAudioDeltaAlias = Assert<
  Equals<RealtimeServerEventOf<"response.audio.delta">, RealtimeResponseAudioDeltaEvent>
>;
export type LookupItemCreated = Assert<
  Equals<
    RealtimeServerEventOf<"conversation.item.created">,
    RealtimeConversationItemCreatedEvent
  >
>;
export type LookupUnknownEvent = Assert<
  Equals<RealtimeServerEventOf<"response.future_event">, RealtimeUnknownServerEvent>
>;
export type LookupDynamicEvent = Assert<
  Equals<RealtimeServerEventOf<string>, RealtimeUnknownServerEvent>
>;
export type LookupFunctionCallDone = Assert<
  Equals<
    RealtimeServerEventOf<"response.function_call_arguments.done">,
    RealtimeFunctionCallArgumentsDoneEvent
  >
>;
export type LookupSessionUpdate = Assert<
  Equals<RealtimeClientEventOf<"session.update">["session"], RealtimeSessionConfig>
>;

export const unknownServerEvent: RealtimeUnknownServerEvent = {
  type: "response.future_event",
  event_id: "evt_future",
  custom_field: 123,
};

export function narrowServerEvent(event: RealtimeServerEvent): string {
  // @ts-expect-error event-specific fields require narrowing on `type`
  void event.delta;
  switch (event.type) {
    case "session.created":
      return event.session.id ?? "";
    case "conversation.created":
      return event.conversation.id;
    case "conversation.item.created":
      return event.item.id;
    case "response.output_audio.delta":
    case "response.audio.delta":
      return event.delta;
    case "response.function_call_arguments.done":
      return `${event.name}:${event.call_id}:${event.arguments}`;
    case "response.done":
      return `${event.response.status}:${event.response.usage?.total_tokens ?? 0}`;
    case "error":
      return `${event.error.code ?? ""}:${event.error.message}`;
    default:
      return event.type;
  }
}

export function typedListeners(conn: RealtimeConnection): Array<() => void> {
  // @ts-expect-error listener receives the event object, not a bare string
  conn.on("response.output_audio.delta", (delta: string) => delta);
  // @ts-expect-error unknown event listener receives RealtimeUnknownServerEvent, not a bare string
  conn.on("response.future_event", (payload: string) => payload);

  const dynamicEventType: string = "response.future_event";

  return [
    conn.on("session.created", (e) => void e.session.model),
    conn.on("conversation.created", (e) => void e.conversation.id),
    conn.on("conversation.item.created", (e) => void e.item.id),
    conn.on("response.output_audio.delta", (e) => void e.delta.length),
    conn.on("response.audio.delta", (e) => void e.delta.length),
    conn.on("response.function_call_arguments.done", (e) => {
      void e.name;
      void e.call_id;
      void e.arguments;
    }),
    conn.on("error", (e) => void e.error.message),
    conn.on("response.future_event", (e) => {
      const unknownEvent: RealtimeUnknownServerEvent = e;
      const eventType: string = unknownEvent.type;
      void eventType;
      void e.event_id;
      void e["custom_field"];
      // @ts-expect-error unknown event is not assignable to RealtimeServerEvent
      void narrowServerEvent(e);
    }),
    conn.on(dynamicEventType, (e) => {
      const unknownEvent: RealtimeUnknownServerEvent = e;
      void unknownEvent.type;
    }),
    conn.on("*", (e) => {
      if (e.type === "session.created") {
        void e.session.id;
      }
      void narrowServerEvent(e);
    }),
    conn.onAudio((bytes) => void bytes.byteLength),
    conn.onError((err) => void err.message),
  ];
}

export async function connectAndIterate(client: Grok): Promise<RealtimeCloseInfo> {
  const conn = await client.voice.realtime.connect({
    model: "grok-voice-latest",
    reasoning: { effort: "high" },
    conversation_id: "conv_1",
  });
  conn.send({
    type: "session.update",
    session: {
      voice: "eve",
      instructions: "Be helpful.",
      turn_detection: { type: "server_vad", idle_timeout_ms: 5000 },
      resumption: { enabled: true },
      audio: {
        input: { format: { type: "audio/pcm", rate: 24000 }, transport: "binary" },
        output: { format: { type: "audio/opus" }, transport: "binary", speed: 1.0 },
      },
    },
  });
  conn.sendAudio(new Uint8Array([1, 2, 3]));
  for await (const event of conn) {
    if (event.type === "response.output_audio_transcript.delta") {
      void event.delta.length;
    }
  }
  return await conn.closed;
}

export const clientEvents = [
  { type: "session.update", session: { voice: "ara" } },
  { type: "input_audio_buffer.append", audio: "AAAA" },
  { type: "input_audio_buffer.commit" },
  { type: "input_audio_buffer.clear" },
  {
    type: "conversation.item.create",
    item: { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] },
  },
  {
    type: "conversation.item.create",
    item: { type: "function_call", name: "get_weather", arguments: "{}", call_id: "call_1" },
  },
  {
    type: "conversation.item.create",
    item: { type: "function_call_output", call_id: "call_1", output: "{}" },
  },
  {
    type: "conversation.item.create",
    item: {
      type: "force_message",
      role: "assistant",
      interruptible: false,
      content: [{ type: "output_text", text: "Recorded." }],
    },
  },
  { type: "conversation.item.delete", item_id: "msg_1" },
  { type: "conversation.item.truncate", item_id: "msg_1", content_index: 0, audio_end_ms: 500 },
  { type: "response.create", response: { modalities: ["audio"], instructions: "Short." } },
  { type: "response.cancel", response_id: "resp_1" },
] satisfies Array<RealtimeClientEvent>;

export const tools = [
  { type: "function", name: "send_dtmf" },
  {
    type: "function",
    function: { name: "get_weather", parameters: { type: "object" } },
  },
  { type: "web_search", allowed_domains: ["x.ai"], location: { country: "US" } },
  { type: "x_search", excluded_x_handles: ["spam"], from_date: "2026-01-01" },
  { type: "file_search", vector_store_ids: ["col_1"], max_num_results: 5 },
  { type: "mcp", server_label: "docs", server_url: "https://mcp.example.com/mcp" },
] satisfies Array<RealtimeTool>;

export const badWebSearch: RealtimeTool = {
  type: "web_search",
  allowed_domains: ["x.ai"],
  // @ts-expect-error allowed_domains and excluded_domains are mutually exclusive
  excluded_domains: ["example.com"],
};

export const badXSearch: RealtimeTool = {
  type: "x_search",
  allowed_x_handles: ["xai"],
  // @ts-expect-error allowed_x_handles and excluded_x_handles are mutually exclusive
  excluded_x_handles: ["other"],
};

export const serverConnectOpts: RealtimeConnectOptions = {
  model: "grok-voice-latest",
  call_id: "call_123",
  WebSocket: globalThis.WebSocket,
};

export const browserConnectOpts: ConnectRealtimeOptions = {
  clientSecret: { value: "secret" },
  model: "grok-voice-latest",
  WebSocket: globalThis.WebSocket,
};

export const browserConnectWithFullSecret: ConnectRealtimeOptions = {
  clientSecret: { value: "secret", expires_at: 1_750_000_000 },
  model: "grok-voice-latest",
};

export const badBrowserOpts: ConnectRealtimeOptions = {
  clientSecret: "secret",
  // @ts-expect-error apiKey is disallowed on connectRealtime
  apiKey: "xai-key",
};

export type DoneOutputItemExcludesInProgress = Assert<
  Equals<
    Exclude<RealtimeResponseOutputItemDoneEvent["item"]["status"], undefined>,
    "completed" | "cancelled" | "incomplete"
  >
>;

export function checkSchemaConstraints(
  created: RealtimeResponseCreatedEvent,
  done: RealtimeResponseDoneEvent,
  session: RealtimeSession,
): void {
  // @ts-expect-error usage is not documented on response.created
  void created.response.usage;
  // @ts-expect-error output is not documented on response.done
  void done.response.output;
  // @ts-expect-error resumption is not documented on session.created / session.updated
  void session.resumption;
  // @ts-expect-error audio is not documented on session.created / session.updated
  void session.audio;
}
