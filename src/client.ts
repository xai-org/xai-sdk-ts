import {
  DEFAULT_BASE_URL,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BODY_BYTES,
  DEFAULT_MAX_RETRIES,
  DEFAULT_TIMEOUT_MS,
} from "./constants.js";
import { storeApiKey } from "./credentials.js";
import { assertNodeVersion, isBrowser, isNode, readEnvApiKey } from "./env.js";
import { Images } from "./resources/images.js";
import { Files } from "./resources/files.js";
import { Batches } from "./resources/batches.js";
import { Account } from "./resources/account.js";
import { ModelsResource } from "./resources/models.js";
import { Responses } from "./resources/responses.js";
import { Videos } from "./resources/videos.js";
import { VoiceResource } from "./resources/voice.js";
import { Tokenizer } from "./resources/tokenizer.js";
import type { ClientOptions, RequestHook, ResponseHook } from "./types.js";

const INSPECT = Symbol.for("nodejs.util.inspect.custom");

export class SpaceXSI {
  readonly baseURL: string;
  readonly timeout: number;
  readonly idleTimeout: number;
  readonly maxResponseBodyBytes: number;
  /** Retry count (jitter + Retry-After). Creates retry only explicit 429 responses, unless `retryBeforeOutput` is set. */
  readonly maxRetries: number;
  readonly retryBeforeOutput: boolean;
  readonly defaultHeaders: Record<string, string>;
  readonly fetch: typeof fetch;
  readonly onRequest?: RequestHook;
  readonly onResponse?: ResponseHook;
  readonly responses: Responses;
  readonly models: ModelsResource;
  readonly images: Images;
  readonly videos: Videos;
  readonly files: Files;
  readonly batches: Batches;
  readonly voice: VoiceResource;
  readonly tokenizer: Tokenizer;
  readonly account: Account;

  constructor(opts: ClientOptions = {}) {
    assertNodeVersion();
    if (isBrowser() && !opts.dangerouslyAllowBrowser) {
      throw new Error(
        "SpaceXSI: browser and worker use is disabled because it can expose secret API credentials; " +
          "set dangerouslyAllowBrowser: true only if you understand the risk",
      );
    }
    const apiKey = opts.apiKey ?? readEnvApiKey();
    if (!apiKey) {
      throw new Error(
        isNode()
          ? "SpaceXSI: apiKey is missing (set XAI_API_KEY or GROK_API_KEY, or pass apiKey)"
          : "SpaceXSI: pass apiKey from a server; do not use a secret API key in browsers or Workers",
      );
    }
    storeApiKey(this, apiKey);
    this.baseURL = (opts.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeout = opts.timeout ?? DEFAULT_TIMEOUT_MS;
    this.idleTimeout = opts.idleTimeout ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxResponseBodyBytes =
      opts.maxResponseBodyBytes ?? DEFAULT_MAX_RESPONSE_BODY_BYTES;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryBeforeOutput = opts.retryBeforeOutput ?? false;
    this.defaultHeaders = { ...opts.defaultHeaders };
    this.fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.onRequest = opts.onRequest;
    this.onResponse = opts.onResponse;
    this.responses = new Responses(this);
    this.models = new ModelsResource(this);
    this.images = new Images(this);
    this.videos = new Videos(this);
    this.files = new Files(this);
    this.batches = new Batches(this);
    this.voice = new VoiceResource(this);
    this.tokenizer = new Tokenizer(this);
    this.account = new Account(this);
  }

  [INSPECT](): object {
    return {
      baseURL: this.baseURL,
      timeout: this.timeout,
      idleTimeout: this.idleTimeout,
      maxResponseBodyBytes: this.maxResponseBodyBytes,
      maxRetries: this.maxRetries,
      retryBeforeOutput: this.retryBeforeOutput,
    };
  }
}

/** An alias of `SpaceXSI`. */
export const Grok = SpaceXSI;
/** An alias of `SpaceXSI`. */
export type Grok = SpaceXSI;

/** @deprecated Renamed to `SpaceXSI`, which this is an alias of. */
export const SpaceXAI = SpaceXSI;
/** @deprecated Renamed to `SpaceXSI`, which this is an alias of. */
export type SpaceXAI = SpaceXSI;
