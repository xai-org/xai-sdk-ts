import type { RealtimeModelId, VoiceId } from "./generated/voice.js";
import type { ClientSecret, RequestHeaders } from "./types.js";

/** Supported output modalities for a realtime session or response. */
export type RealtimeModality = "text" | "audio";

/** Controls whether the realtime model uses reasoning. Defaults to `"high"`. */
export type RealtimeReasoningEffort = "high" | "none";

export type RealtimeReasoningConfig = {
  effort?: RealtimeReasoningEffort;
};

/** Audio encoding codec for realtime input or output. */
export type RealtimeAudioFormatType = "audio/pcm" | "audio/pcmu" | "audio/pcma" | "audio/opus";

/** Supported PCM sample rates in Hz. Defaults to 24000; use 8000 for G.711 telephony. */
export type RealtimePcmSampleRate = 8000 | 11025 | 16000 | 22050 | 24000 | 32000 | 44100 | 48000;

/** Wire path for realtime audio: base64 in JSON events or raw codec bytes in binary frames. */
export type RealtimeAudioTransport = "json" | "binary";

export type RealtimeAudioFormat = {
  type?: RealtimeAudioFormatType;
  /** Sample rate in Hz (PCM only). Defaults to 24000. */
  rate?: RealtimePcmSampleRate;
  /** Output packet duration in milliseconds (`audio/opus` output only). Defaults to 10. */
  ptime_ms?: 10 | 20;
};

export type RealtimeInputAudioTranscription = {
  /** Set to `"grok-transcribe"` to receive streaming `conversation.item.input_audio_transcription.updated` events. */
  model?: "grok-transcribe" | (string & {});
  /** BCP-47 language code (for example `ja`, `ar`, `es-MX`, `pt-BR`) to bias transcription. */
  language_hint?: string;
  /** Key terms (product names, proper nouns) to bias transcription toward. Max 100 terms, up to 50 chars each. */
  keyterms?: Array<string>;
};

export type RealtimeAudioInputConfig = {
  format?: RealtimeAudioFormat;
  /** Preferred wire path for input audio. The server accepts both JSON and binary frames for the configured format. */
  transport?: RealtimeAudioTransport;
  transcription?: RealtimeInputAudioTranscription;
};

export type RealtimeAudioOutputConfig = {
  format?: RealtimeAudioFormat;
  /** Wire path for assistant audio. Mid-session changes apply at the next response boundary. */
  transport?: RealtimeAudioTransport;
  /** Playback speed multiplier (0.7 to 1.5, default 1.0). */
  speed?: number;
};

export type RealtimeAudioConfig = {
  input?: RealtimeAudioInputConfig;
  output?: RealtimeAudioOutputConfig;
};

export type RealtimeTurnDetection = {
  /** `"server_vad"` for automatic detection, or `null` for manual turns. */
  type?: "server_vad" | null;
  /** Activation threshold for server VAD. */
  threshold?: number;
  /** Audio padding in milliseconds included before detected speech. */
  prefix_padding_ms?: number;
  /** Silence duration in milliseconds used to detect the end of speech. */
  silence_duration_ms?: number;
  /** Re-engage the user if no speech is detected for this many milliseconds after a response ends. */
  idle_timeout_ms?: number | null;
};

/** Session resumption settings (SpaceXSI extension). Caches turns keyed by `conversation_id` and replays them on reconnect. */
export type RealtimeResumptionConfig = {
  /** Opt in to caching and replaying prior turns across reconnects. Defaults to false. */
  enabled?: boolean;
};

export type RealtimeSearchLocation = {
  /** Country name or ISO 3166-1 alpha-2 code. */
  country?: string;
  city?: string;
  region?: string;
  /** IANA timezone, for example `America/Los_Angeles`. */
  timezone?: string;
};

export type RealtimeFunctionDefinition = {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
};

/**
 * Custom function tool for a realtime session. Accepts both the flat Realtime format
 * (`{ type: "function", name, ... }`) and the nested format (`{ type: "function", function: { name, ... } }`).
 */
export type RealtimeFunctionTool =
  | {
      type: "function";
      name: string;
      description?: string;
      parameters?: Record<string, unknown>;
      function?: never;
    }
  | {
      type: "function";
      function: RealtimeFunctionDefinition;
      name?: never;
      description?: never;
      parameters?: never;
    };

export type RealtimeWebSearchTool = {
  type: "web_search";
  location?: RealtimeSearchLocation;
  /** Text-API alias for `location`. */
  user_location?: RealtimeSearchLocation;
  enable_image_understanding?: boolean;
} & (
  | {
      /** Only include results from these domains (max 5). Mutually exclusive with `excluded_domains`. */
      allowed_domains?: Array<string>;
      excluded_domains?: never;
    }
  | {
      /** Exclude results from these domains (max 5). Mutually exclusive with `allowed_domains`. */
      excluded_domains?: Array<string>;
      allowed_domains?: never;
    }
);

export type RealtimeXSearchTool = {
  type: "x_search";
  /** ISO-8601 `YYYY-MM-DD`. Must not be later than `to_date`. */
  from_date?: string;
  /** ISO-8601 `YYYY-MM-DD`. */
  to_date?: string;
  enable_image_understanding?: boolean;
  enable_video_understanding?: boolean;
} & (
  | {
      /** Only include posts from these X handles without `@` (max 20). Mutually exclusive with `excluded_x_handles`. */
      allowed_x_handles?: Array<string>;
      excluded_x_handles?: never;
    }
  | {
      /** Exclude posts from these X handles without `@` (max 20). Mutually exclusive with `allowed_x_handles`. */
      excluded_x_handles?: Array<string>;
      allowed_x_handles?: never;
    }
);

export type RealtimeFileSearchTool = {
  type: "file_search";
  vector_store_ids: Array<string>;
  max_num_results?: number;
};

export type RealtimeMcpTool = {
  type: "mcp";
  /** Unique label for the MCP server (use hyphens, no dots). */
  server_label: string;
  server_url: string;
  allowed_tools?: Array<string>;
  authorization?: string;
  headers?: Record<string, string>;
  server_description?: string;
};

export type RealtimeTool =
  | RealtimeFunctionTool
  | RealtimeWebSearchTool
  | RealtimeXSearchTool
  | RealtimeFileSearchTool
  | RealtimeMcpTool;

/** Session configuration sent in `session.update`. */
export type RealtimeSessionConfig = {
  model?: RealtimeModelId;
  instructions?: string;
  reasoning?: RealtimeReasoningConfig;
  /** Built-in voice ID (for example `eve`, `ara`) or a custom voice ID. */
  voice?: VoiceId;
  turn_detection?: RealtimeTurnDetection | null;
  resumption?: RealtimeResumptionConfig;
  audio?: RealtimeAudioConfig;
  tools?: Array<RealtimeTool>;
  /** Spoken-text find-and-replace map applied before TTS without changing the transcript. */
  replace?: Record<string, string> | null;
};

/** Input audio settings returned on `session.created` and `session.updated`. */
export type RealtimeSessionAudioInput = RealtimeAudioInputConfig & {
  /** Turn detection settings active for input audio. */
  turn_detection?: RealtimeTurnDetection | null;
};

/** Output audio settings returned on `session.created` and `session.updated`. */
export type RealtimeSessionAudioOutput = RealtimeAudioOutputConfig & {
  /** Voice ID active for output audio. */
  voice?: VoiceId;
};

/** Audio settings returned on `session.created` and `session.updated`. */
export type RealtimeSessionAudio = {
  /** Active input audio settings. */
  input?: RealtimeSessionAudioInput;
  /** Active output audio settings. */
  output?: RealtimeSessionAudioOutput;
};

/** Session object returned in `session.created` and `session.updated`. */
export type RealtimeSession = {
  id?: string;
  type?: "realtime";
  object?: "realtime.session";
  model?: RealtimeModelId;
  instructions?: string;
  reasoning?: RealtimeReasoningConfig;
  voice?: VoiceId;
  modalities?: Array<RealtimeModality>;
  turn_detection?: RealtimeTurnDetection | null;
  /** Active input and output audio settings for the session. */
  audio?: RealtimeSessionAudio;
  tools?: Array<RealtimeTool>;
  replace?: Record<string, string> | null;
};

export type RealtimeConversation = {
  id: string;
  object: "realtime.conversation";
};

export type RealtimeItemStatus = "completed" | "in_progress" | "cancelled" | "incomplete";

export type RealtimeInputContentPart =
  | { type: "input_text"; text: string }
  | { type: "output_text"; text: string }
  | { type: "text"; text: string }
  | { type: "input_audio"; audio?: string; transcript?: string }
  | { type: "audio"; audio?: string; transcript?: string };

export type RealtimeMessageItemInput = {
  type: "message";
  role: "user" | "assistant" | "system";
  id?: string;
  content: Array<RealtimeInputContentPart>;
};

export type RealtimeFunctionCallItemInput = {
  type: "function_call";
  name: string;
  arguments: string;
  call_id?: string;
  id?: string;
};

export type RealtimeFunctionCallOutputItemInput = {
  type: "function_call_output";
  call_id: string;
  output: string;
  id?: string;
};

/**
 * Make the agent speak a verbatim, TTS-synthesized line without invoking the model (SpaceXSI extension).
 * Do not send `response.create` after this item; it produces a complete turn on its own.
 */
export type RealtimeForceMessageItemInput = {
  type: "force_message";
  role: "assistant";
  content: Array<{ type: "output_text"; text: string }>;
  /** When false, caller audio is dropped until playback finishes. Defaults to true. */
  interruptible?: boolean;
};

export type RealtimeClientConversationItem =
  | RealtimeMessageItemInput
  | RealtimeFunctionCallItemInput
  | RealtimeFunctionCallOutputItemInput
  | RealtimeForceMessageItemInput;

export type RealtimeServerContentPart = {
  type: "input_audio" | "input_text" | "text" | "output_text" | "audio";
  transcript?: string | null;
  text?: string;
};

export type RealtimeServerMessageItem = {
  id: string;
  object?: "realtime.item";
  type: "message";
  status?: RealtimeItemStatus;
  role: "user" | "assistant" | "system";
  content: Array<RealtimeServerContentPart>;
};

export type RealtimeServerFunctionCallItem = {
  id: string;
  object?: "realtime.item";
  type: "function_call";
  status?: RealtimeItemStatus;
  call_id: string;
  name: string;
  arguments?: string;
};

export type RealtimeServerFunctionCallOutputItem = {
  id: string;
  object?: "realtime.item";
  type: "function_call_output";
  status?: "completed" | "in_progress";
  call_id: string;
  output: string;
};

export type RealtimeServerConversationItem =
  | RealtimeServerMessageItem
  | RealtimeServerFunctionCallItem
  | RealtimeServerFunctionCallOutputItem;

export type RealtimeResponseOutputItem =
  | (Omit<RealtimeServerMessageItem, "role"> & { role: "assistant" })
  | RealtimeServerFunctionCallItem;

export type RealtimeResponseDoneOutputItem =
  | (Omit<RealtimeServerMessageItem, "role" | "status"> & {
      role: "assistant";
      status?: "completed" | "cancelled" | "incomplete";
    })
  | (Omit<RealtimeServerFunctionCallItem, "status"> & {
      status?: "completed" | "cancelled" | "incomplete";
    });

export type RealtimeResponseContentPart = {
  type: "audio" | "text";
  transcript?: string;
};

export type RealtimeResponseStatus = "in_progress" | "completed" | "cancelled" | "incomplete";

export type RealtimeUsage = {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
};

/** Audio duration usage reported on `response.done`. */
export type RealtimeAudioUsage = {
  /** Billable audio duration for the response, in seconds. */
  billable_audio_seconds?: number;
  /** Assistant output audio duration for the response, in seconds. */
  output_audio_seconds?: number;
};

export type RealtimeResponse = {
  id: string;
  object?: "realtime.response";
  status: RealtimeResponseStatus;
  /** Additional details about the response status, when available. */
  status_details?: Record<string, unknown> | null;
  output?: Array<RealtimeResponseOutputItem>;
  usage?: RealtimeUsage;
  metadata?: Record<string, string> | null;
};

export type RealtimeResponseCreateConfig = {
  modalities?: Array<RealtimeModality> | null;
  /** Per-response system prompt override for this turn only. */
  instructions?: string | null;
  /** Key-value metadata echoed back on `response.created` and `response.done`. Up to 16 pairs. */
  metadata?: Record<string, string> | null;
};

export type RealtimeErrorType =
  | "invalid_request_error"
  | "invalid_event"
  | "internal_error"
  | "timeout"
  | "max_duration"
  | (string & {});

export type RealtimeError = {
  type?: RealtimeErrorType;
  code?: string;
  message: string;
  param?: string | null;
  event_id?: string | null;
};

export type RealtimeMcpError = {
  type?: string;
  message: string;
};

/* -------------------------------------------------------------------------- */
/* Client events (client -> server)                                           */
/* -------------------------------------------------------------------------- */

export type RealtimeSessionUpdateEvent = {
  type: "session.update";
  event_id?: string;
  session: RealtimeSessionConfig;
};

export type RealtimeInputAudioBufferAppendEvent = {
  type: "input_audio_buffer.append";
  event_id?: string;
  /** Base64-encoded audio chunk. */
  audio: string;
};

export type RealtimeInputAudioBufferCommitEvent = {
  type: "input_audio_buffer.commit";
  event_id?: string;
};

export type RealtimeInputAudioBufferClearEvent = {
  type: "input_audio_buffer.clear";
  event_id?: string;
};

export type RealtimeConversationItemCreateEvent = {
  type: "conversation.item.create";
  event_id?: string;
  previous_item_id?: string;
  item: RealtimeClientConversationItem;
};

export type RealtimeConversationItemDeleteEvent = {
  type: "conversation.item.delete";
  event_id?: string;
  item_id: string;
};

export type RealtimeConversationItemTruncateEvent = {
  type: "conversation.item.truncate";
  event_id?: string;
  item_id: string;
  content_index: number;
  audio_end_ms: number;
};

export type RealtimeResponseCreateEvent = {
  type: "response.create";
  event_id?: string;
  response?: RealtimeResponseCreateConfig;
};

export type RealtimeResponseCancelEvent = {
  type: "response.cancel";
  event_id?: string;
  response_id?: string;
};

/** Discriminated union of all documented Realtime client events. */
export type RealtimeClientEvent =
  | RealtimeSessionUpdateEvent
  | RealtimeInputAudioBufferAppendEvent
  | RealtimeInputAudioBufferCommitEvent
  | RealtimeInputAudioBufferClearEvent
  | RealtimeConversationItemCreateEvent
  | RealtimeConversationItemDeleteEvent
  | RealtimeConversationItemTruncateEvent
  | RealtimeResponseCreateEvent
  | RealtimeResponseCancelEvent;

/** Look up a Realtime client event by its `type` string. */
export type RealtimeClientEventOf<T extends RealtimeClientEvent["type"]> = Extract<
  RealtimeClientEvent,
  { type: T }
>;

/* -------------------------------------------------------------------------- */
/* Server events (server -> client)                                           */
/* -------------------------------------------------------------------------- */

export type RealtimeSessionCreatedEvent = {
  type: "session.created";
  event_id?: string;
  session: RealtimeSession;
};

export type RealtimeConversationCreatedEvent = {
  type: "conversation.created";
  event_id?: string;
  conversation: RealtimeConversation;
};

export type RealtimeSessionUpdatedEvent = {
  type: "session.updated";
  event_id?: string;
  session: RealtimeSession;
};

export type RealtimeInputAudioBufferSpeechStartedEvent = {
  type: "input_audio_buffer.speech_started";
  event_id?: string;
  item_id?: string;
  audio_start_ms?: number;
};

export type RealtimeInputAudioBufferSpeechStoppedEvent = {
  type: "input_audio_buffer.speech_stopped";
  event_id?: string;
  item_id?: string;
  audio_end_ms?: number;
};

export type RealtimeInputAudioBufferCommittedEvent = {
  type: "input_audio_buffer.committed";
  event_id?: string;
  previous_item_id?: string | null;
  item_id: string;
};

export type RealtimeInputAudioBufferTimeoutTriggeredEvent = {
  type: "input_audio_buffer.timeout_triggered";
  event_id?: string;
  item_id: string;
  previous_item_id?: string | null;
  audio_start_ms: number;
  audio_end_ms: number;
};

export type RealtimeInputAudioBufferClearedEvent = {
  type: "input_audio_buffer.cleared";
  event_id?: string;
};

export type RealtimeConversationItemDeletedEvent = {
  type: "conversation.item.deleted";
  event_id?: string;
  item_id: string;
};

export type RealtimeConversationItemAddedEvent = {
  type: "conversation.item.added";
  event_id?: string;
  previous_item_id?: string | null;
  item: RealtimeServerConversationItem;
};

/** Emitted when session resumption replays cached conversation turns on reconnect. */
export type RealtimeConversationItemCreatedEvent = {
  type: "conversation.item.created";
  event_id?: string;
  previous_item_id?: string | null;
  item: RealtimeServerConversationItem;
};

export type RealtimeConversationItemTruncatedEvent = {
  type: "conversation.item.truncated";
  event_id?: string;
  item_id: string;
  content_index: number;
  audio_end_ms: number;
  /** Truncated transcript up to `audio_end_ms` (SpaceXSI extension). */
  transcript?: string;
};

export type RealtimeInputAudioTranscriptionCompletedEvent = {
  type: "conversation.item.input_audio_transcription.completed";
  event_id?: string;
  item_id: string;
  transcript: string;
  content_index?: number;
};

export type RealtimeInputAudioTranscriptionUpdatedEvent = {
  type: "conversation.item.input_audio_transcription.updated";
  event_id?: string;
  item_id: string;
  /** Cumulative transcript so far, which may correct earlier updates. */
  transcript: string;
};

export type RealtimeDtmfEventReceivedEvent = {
  type: "input_audio_buffer.dtmf_event_received";
  event_id?: string;
  /** DTMF digit or symbol (`0` to `9`, `*`, `#`). */
  event: string;
  /** Unix timestamp in seconds when the tone was received. */
  received_at: number;
};

export type RealtimeResponseCreatedEvent = {
  type: "response.created";
  event_id?: string;
  response: Omit<RealtimeResponse, "usage">;
};

export type RealtimeResponseOutputItemAddedEvent = {
  type: "response.output_item.added";
  event_id?: string;
  response_id: string;
  output_index: number;
  item: RealtimeResponseOutputItem;
};

export type RealtimeResponseOutputItemDoneEvent = {
  type: "response.output_item.done";
  event_id?: string;
  response_id: string;
  output_index: number;
  item: RealtimeResponseDoneOutputItem;
};

export type RealtimeResponseContentPartAddedEvent = {
  type: "response.content_part.added";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  part: RealtimeResponseContentPart;
};

export type RealtimeResponseContentPartDoneEvent = {
  type: "response.content_part.done";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  part: RealtimeResponseContentPart;
};

export type RealtimeResponseOutputAudioTranscriptDeltaEvent = {
  type: "response.output_audio_transcript.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
  delta: string;
};

export type RealtimeResponseOutputAudioTranscriptDoneEvent = {
  type: "response.output_audio_transcript.done";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
  transcript?: string;
};

export type RealtimeResponseOutputAudioDeltaEvent = {
  type: "response.output_audio.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
  /** Base64-encoded audio chunk. */
  delta: string;
  /** Duration of this audio chunk in milliseconds. */
  audio_duration_ms?: number;
};

/** Alias of `response.output_audio.delta` carrying a base64-encoded audio chunk. */
export type RealtimeResponseAudioDeltaEvent = {
  type: "response.audio.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
  /** Base64-encoded audio chunk. */
  delta: string;
  /** Duration of this audio chunk in milliseconds. */
  audio_duration_ms?: number;
};

export type RealtimeResponseOutputAudioDoneEvent = {
  type: "response.output_audio.done";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
};

/**
 * Assistant audio started playing to the caller. Only sent on SIP calls, not on direct WebSocket connections.
 * A response that starts while audio is still playing does not send another `output_audio_buffer.started`.
 */
export type RealtimeOutputAudioBufferStartedEvent = {
  type: "output_audio_buffer.started";
  event_id?: string;
  /** ID of the response. */
  response_id: string;
};

/** Assistant audio finished playing to the caller. Only sent on SIP calls, not on direct WebSocket connections. */
export type RealtimeOutputAudioBufferStoppedEvent = {
  type: "output_audio_buffer.stopped";
  event_id?: string;
  /** ID of the last response that played. */
  response_id: string;
};

/**
 * Assistant audio still playing to the caller was cut off, for example by a barge-in or `response.cancel`.
 * Only sent on SIP calls, not on direct WebSocket connections.
 */
export type RealtimeOutputAudioBufferClearedEvent = {
  type: "output_audio_buffer.cleared";
  event_id?: string;
  /** ID of the response that was cut off. */
  response_id: string;
};

export type RealtimeResponseTextDeltaEvent = {
  type: "response.text.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
  delta: string;
};

export type RealtimeResponseOutputTextDeltaEvent = {
  type: "response.output_text.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  content_index?: number;
  delta: string;
};

export type RealtimeFunctionCallArgumentsDeltaEvent = {
  type: "response.function_call_arguments.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  call_id: string;
  delta: string;
};

export type RealtimeFunctionCallArgumentsDoneEvent = {
  type: "response.function_call_arguments.done";
  event_id?: string;
  response_id: string;
  item_id: string;
  output_index?: number;
  call_id: string;
  name: string;
  /** JSON string of the function arguments. */
  arguments: string;
};

export type RealtimeMcpListToolsInProgressEvent = {
  type: "mcp_list_tools.in_progress";
  event_id?: string;
  item_id: string;
};

export type RealtimeMcpListToolsCompletedEvent = {
  type: "mcp_list_tools.completed";
  event_id?: string;
  item_id: string;
};

export type RealtimeMcpListToolsFailedEvent = {
  type: "mcp_list_tools.failed";
  event_id?: string;
  item_id: string;
  error: RealtimeMcpError;
};

export type RealtimeMcpCallArgumentsDeltaEvent = {
  type: "response.mcp_call_arguments.delta";
  event_id?: string;
  response_id: string;
  item_id: string;
  call_id: string;
  delta: string;
};

export type RealtimeMcpCallArgumentsDoneEvent = {
  type: "response.mcp_call_arguments.done";
  event_id?: string;
  response_id: string;
  item_id: string;
  call_id: string;
  name: string;
  /** JSON string of the tool arguments. */
  arguments: string;
};

export type RealtimeMcpCallInProgressEvent = {
  type: "response.mcp_call.in_progress";
  event_id?: string;
  item_id: string;
  output_index?: number;
};

export type RealtimeMcpCallCompletedEvent = {
  type: "response.mcp_call.completed";
  event_id?: string;
  item_id: string;
  output_index?: number;
};

export type RealtimeMcpCallFailedEvent = {
  type: "response.mcp_call.failed";
  event_id?: string;
  item_id: string;
  output_index?: number;
  error: RealtimeMcpError;
};

export type RealtimeResponseDoneEvent = {
  type: "response.done";
  event_id?: string;
  /** Identifier of the completed response. */
  response_id?: string;
  response: Omit<RealtimeResponse, "status" | "output"> & {
    status: "completed" | "cancelled" | "incomplete";
  };
  /** Audio duration usage for the completed response. */
  usage?: RealtimeAudioUsage;
};

/** Periodic keepalive event sent by the server. */
export type RealtimePingEvent = {
  type: "ping";
  event_id?: string;
  /** Server timestamp when the ping was emitted. */
  timestamp?: number;
};

export type RealtimeErrorEvent = {
  type: "error";
  event_id?: string;
  error: RealtimeError;
};

/**
 * Discriminated union of all documented Realtime server events.
 *
 * For forward compatibility, events with other `type` strings can appear at runtime on
 * `on("*")` and the async iterator, so a `default` branch should handle unrecognized events.
 */
export type RealtimeServerEvent =
  | RealtimeSessionCreatedEvent
  | RealtimeConversationCreatedEvent
  | RealtimeSessionUpdatedEvent
  | RealtimeInputAudioBufferSpeechStartedEvent
  | RealtimeInputAudioBufferSpeechStoppedEvent
  | RealtimeInputAudioBufferCommittedEvent
  | RealtimeInputAudioBufferTimeoutTriggeredEvent
  | RealtimeInputAudioBufferClearedEvent
  | RealtimeConversationItemDeletedEvent
  | RealtimeConversationItemAddedEvent
  | RealtimeConversationItemCreatedEvent
  | RealtimeConversationItemTruncatedEvent
  | RealtimeInputAudioTranscriptionCompletedEvent
  | RealtimeInputAudioTranscriptionUpdatedEvent
  | RealtimeDtmfEventReceivedEvent
  | RealtimeResponseCreatedEvent
  | RealtimeResponseOutputItemAddedEvent
  | RealtimeResponseOutputItemDoneEvent
  | RealtimeResponseContentPartAddedEvent
  | RealtimeResponseContentPartDoneEvent
  | RealtimeResponseOutputAudioTranscriptDeltaEvent
  | RealtimeResponseOutputAudioTranscriptDoneEvent
  | RealtimeResponseOutputAudioDeltaEvent
  | RealtimeResponseAudioDeltaEvent
  | RealtimeResponseOutputAudioDoneEvent
  | RealtimeOutputAudioBufferStartedEvent
  | RealtimeOutputAudioBufferStoppedEvent
  | RealtimeOutputAudioBufferClearedEvent
  | RealtimeResponseTextDeltaEvent
  | RealtimeResponseOutputTextDeltaEvent
  | RealtimeFunctionCallArgumentsDeltaEvent
  | RealtimeFunctionCallArgumentsDoneEvent
  | RealtimeMcpListToolsInProgressEvent
  | RealtimeMcpListToolsCompletedEvent
  | RealtimeMcpListToolsFailedEvent
  | RealtimeMcpCallArgumentsDeltaEvent
  | RealtimeMcpCallArgumentsDoneEvent
  | RealtimeMcpCallInProgressEvent
  | RealtimeMcpCallCompletedEvent
  | RealtimeMcpCallFailedEvent
  | RealtimeResponseDoneEvent
  | RealtimePingEvent
  | RealtimeErrorEvent;

/** A server event whose `type` is not recognized by this SDK version. Delivered as-is from the server. */
export type RealtimeUnknownServerEvent = {
  type: string;
  event_id?: string;
  [key: string]: unknown;
};

/**
 * Look up a Realtime server event by its `type` string.
 * Known documented types resolve to their typed event; other strings resolve to `RealtimeUnknownServerEvent`.
 */
export type RealtimeServerEventOf<
  T extends RealtimeServerEvent["type"] | (string & {}),
> = T extends RealtimeServerEvent["type"]
  ? Extract<RealtimeServerEvent, { type: T }>
  : RealtimeUnknownServerEvent;

/* -------------------------------------------------------------------------- */
/* Connection, WebSocket, and SIP REST options                                */
/* -------------------------------------------------------------------------- */

/** Minimal WebSocket instance compatible with browser WebSocket, Node 22 WebSocket, and `ws`. */
export interface RealtimeWebSocket {
  readonly readyState: number;
  binaryType?: string;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: (event: unknown) => void): void;
  addEventListener(type: "message", listener: (event: unknown) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: "close", listener: (event: unknown) => void): void;
  removeEventListener(type: "open", listener: (event: unknown) => void): void;
  removeEventListener(type: "message", listener: (event: unknown) => void): void;
  removeEventListener(type: "error", listener: (event: unknown) => void): void;
  removeEventListener(type: "close", listener: (event: unknown) => void): void;
}

/** WebSocket constructor accepted by `connect()` and `connectRealtime()`. */
export type RealtimeWebSocketConstructor =
  | (new (url: string, protocols?: string | Array<string>) => RealtimeWebSocket)
  | (new (
      url: string,
      options?: { headers?: Record<string, string>; protocols?: string | Array<string> },
    ) => RealtimeWebSocket);

/** Close details resolved by `RealtimeConnection.closed`. */
export type RealtimeCloseInfo = {
  code: number;
  reason: string;
  wasClean: boolean;
};

/** Options for server-side `client.voice.realtime.connect()`. */
export type RealtimeConnectOptions = {
  /** Model to use for the session. Defaults to `grok-voice-latest` on the server. Ignored when `call_id` is set. */
  model?: RealtimeModelId;
  /** SIP call identifier from a `realtime.call.incoming` webhook. Requires API key authentication. */
  call_id?: string;
  /** Conversation ID from a prior `conversation.created` event to resume a cached session. */
  conversation_id?: string;
  /** Reasoning settings applied at connection time via the `reasoning.effort` query parameter. */
  reasoning?: RealtimeReasoningConfig;
  /** Extra headers for the WebSocket upgrade request. */
  headers?: RequestHeaders;
  /** Abort signal to cancel the connection attempt before it opens. */
  signal?: AbortSignal;
  /** Maximum time in milliseconds to wait for the WebSocket to open. Defaults to 30000 (30 seconds). */
  timeout?: number;
  /**
   * Maximum number of unread events buffered for async iteration. Defaults to 1000.
   * When the buffer is full, the oldest unread event is dropped.
   */
  maxEventBufferSize?: number;
  /** Custom WebSocket constructor (for tests or libraries such as `ws`). Defaults to `globalThis.WebSocket`. */
  WebSocket?: RealtimeWebSocketConstructor;
};

/** Options for standalone `connectRealtime()`, authenticating with an ephemeral client secret. */
export type ConnectRealtimeOptions = {
  /** Ephemeral client secret from `client.voice.clientSecrets.create()`, either the object or its `value` string. */
  clientSecret: string | ClientSecret | Pick<ClientSecret, "value">;
  /** Model to use for the session. Defaults to `grok-voice-latest` on the server. */
  model?: RealtimeModelId;
  /** Conversation ID from a prior `conversation.created` event to resume a cached session. */
  conversation_id?: string;
  /** Reasoning settings applied at connection time via the `reasoning.effort` query parameter. */
  reasoning?: RealtimeReasoningConfig;
  /** Base API URL. Defaults to `https://api.grok.com/v1`. `https:` becomes `wss:` and `http:` becomes `ws:`. */
  baseURL?: string;
  /** Abort signal to cancel the connection attempt before it opens. */
  signal?: AbortSignal;
  /** Maximum time in milliseconds to wait for the WebSocket to open. Defaults to 30000 (30 seconds). */
  timeout?: number;
  /**
   * Maximum number of unread events buffered for async iteration. Defaults to 1000.
   * When the buffer is full, the oldest unread event is dropped.
   */
  maxEventBufferSize?: number;
  /** Custom WebSocket constructor (for tests or libraries such as `ws`). Defaults to `globalThis.WebSocket`. */
  WebSocket?: RealtimeWebSocketConstructor;
  /** API keys are not accepted by `connectRealtime()`; use `client.voice.realtime.connect()` on the server. */
  apiKey?: never;
};

/** Request body for `client.voice.calls.refer()`. */
export type RealtimeCallReferParams = {
  /** SIP REFER destination: `tel:+E.164` for PSTN or `sip:user@host` for direct SIP routing. */
  target_uri: string;
};
