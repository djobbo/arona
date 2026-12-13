import { Clock, Effect, Option, Result, Redacted, Schema } from "effect";
import type * as Mac from "effect/crypto/Mac";
import * as MacModule from "effect/crypto/Mac";
import { Hex } from "effect/encoding";
import { slackError, type SlackError } from "./errors";
import {
  SlackBlockActionBodySchema,
  SlackBlockSuggestionBodySchema,
  SlackCommandBodySchema,
  SlackEventSchema,
  SlackHttpPayloadSchema,
  SlackViewClosedBodySchema,
  SlackViewSubmissionBodySchema,
} from "./schema";
import {
  SlackCommandPayload,
  SlackOptionsPayload,
  SlackViewClosedPayload,
  SlackViewSubmissionPayload,
} from "./types";
import type { SlackEvent, SlackInteractionPayload } from "./types";

/** The request shape a Slack HTTP handler needs. */
export interface SlackHttpRequest {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}

/** A response a Worker, Node server or test can return unchanged. */
export interface SlackHttpResponse {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body: string;
}

const header = (
  headers: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined => headers[name] ?? headers[name.toLowerCase()];

const textEncoder = new TextEncoder();

/** Slack request bodies are small; the bound is a safety limit, not a Slack limit. */
const DEFAULT_MAX_BODY_BYTES = 1_048_576;

/**
 * Verifies Slack's `v0` HMAC-SHA256 signature.
 *
 * The request timestamp must be within five minutes of `now` (seconds since
 * the epoch). A malformed or missing signature returns `false`; a crypto
 * failure fails with `SlackError`.
 */
export const verifySlackSignature = Effect.fnUntraced(function* (options: {
  readonly signingSecret: string | Redacted.Redacted<string>;
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
  readonly body: string;
  /** Milliseconds since the epoch. Defaults to the Effect clock. */
  readonly now?: number | undefined;
}) {
  if (options.timestamp === undefined || options.signature === undefined) return false;
  const timestamp = Number(options.timestamp);
  if (!Number.isFinite(timestamp)) return false;
  const nowMillis = options.now === undefined ? yield* Clock.currentTimeMillis : options.now;
  const now = Math.floor(nowMillis / 1000);
  if (Math.abs(now - timestamp) > 5 * 60) return false;

  const encoded = options.signature.startsWith("v0=")
    ? options.signature.slice(3)
    : options.signature;
  const tag = Result.getOrUndefined(Hex.decode(encoded));
  if (tag === undefined) return false;

  const secret =
    typeof options.signingSecret === "string"
      ? options.signingSecret
      : Redacted.value(options.signingSecret);
  const key = yield* MacModule.key(MacModule.hmacSha256, textEncoder.encode(secret)).pipe(
    Effect.mapError((cause) =>
      slackError("slack/signature", "Slack signature key setup failed", cause, {
        code: "slack/signature",
        repair: "Provide a valid signing secret and a working Mac layer.",
        retryable: false,
      }),
    ),
  );
  const mac = yield* MacModule.Mac;
  return yield* mac
    .verify(key, tag, textEncoder.encode(`v0:${options.timestamp}:${options.body}`))
    .pipe(
      Effect.mapError((cause) =>
        slackError("slack/signature", "Slack signature verification failed", cause, {
          code: "slack/signature",
          repair: "Provide a working Mac layer and retry the request.",
          retryable: false,
        }),
      ),
    );
});

const json = (body: unknown, status = 200): SlackHttpResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const plain = (body: string, status: number): SlackHttpResponse => ({
  status,
  headers: { "content-type": "text/plain" },
  body,
});

/**
 * Options for the framework-free Slack HTTP receiver.
 *
 * Return the response directly from a Worker, or copy `status`, `headers` and
 * `body` into a Node `ServerResponse`. The handler verifies the signature,
 * answers `url_verification`, parses Events API and Interactivity payloads,
 * and detaches event callbacks so Slack receives its 200 within three seconds.
 */
export interface SlackHttpHandlerOptions {
  readonly signingSecret: Redacted.Redacted<string>;
  readonly onEvent?: ((event: SlackEvent) => Effect.Effect<void, SlackError>) | undefined;
  readonly onInteraction?:
    | ((interaction: SlackInteractionPayload) => Effect.Effect<unknown, SlackError>)
    | undefined;
  /** Milliseconds since the epoch. Defaults to the Effect clock. */
  readonly now?: (() => number) | undefined;
  /**
   * Maximum request body bytes accepted before signature verification.
   * Defaults to 1 MiB, matching the Discord receiver. Rejecting an oversized
   * body before HMAC work keeps an unauthenticated caller from making the
   * receiver hash an arbitrarily large string.
   */
  readonly maxBodyBytes?: number | undefined;
}

/**
 * Callbacks for one request.
 *
 * A transport is often built before the host that routes its interactions,
 * so the handler accepts callbacks per call. Per-call callbacks override the
 * ones supplied to `createSlackHttpHandler`.
 */
export interface SlackHttpHandlers {
  readonly onEvent?: ((event: SlackEvent) => Effect.Effect<void, SlackError>) | undefined;
  readonly onInteraction?:
    | ((interaction: SlackInteractionPayload) => Effect.Effect<unknown, SlackError>)
    | undefined;
}

/** A verified Slack HTTP receiver. */
export interface SlackHttpHandler<R = never> {
  (
    request: SlackHttpRequest,
    handlers?: SlackHttpHandlers,
  ): Effect.Effect<SlackHttpResponse, SlackError, R>;
}

type ParsedBody =
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "command"; readonly value: Readonly<Record<string, string>> };

const parseBody = (request: SlackHttpRequest): ParsedBody | undefined => {
  const contentType = header(request.headers, "content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(request.body);
    const payload = form.get("payload");
    if (payload !== null) {
      try {
        return { kind: "json", value: JSON.parse(payload) };
      } catch {
        return undefined;
      }
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of form) fields[key] = value;
    return { kind: "command", value: fields };
  }
  try {
    return { kind: "json", value: JSON.parse(request.body) };
  } catch {
    return undefined;
  }
};

/**
 * Builds the interaction payload for a decoded body.
 *
 * HTTP interactions are already acknowledged by the response, so `ack` is a
 * no-op. Socket Mode uses the same payload shape with a socket acknowledgement.
 */
const interactionPayload = (value: unknown): SlackInteractionPayload | undefined => {
  const action = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackBlockActionBodySchema)(value),
  );
  if (action !== undefined) {
    const first = action.actions?.[0];
    return first === undefined
      ? undefined
      : { action: first, body: action, payload: first, ack: Effect.void };
  }
  const submitted = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackViewSubmissionBodySchema)(value),
  );
  if (submitted !== undefined) {
    return new SlackViewSubmissionPayload({
      body: submitted,
      payload: submitted.view ?? {},
      ack: Effect.void,
    });
  }
  const closed = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackViewClosedBodySchema)(value),
  );
  if (closed !== undefined) {
    return new SlackViewClosedPayload({
      body: closed,
      payload: closed.view ?? {},
      ack: Effect.void,
    });
  }
  const options = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackBlockSuggestionBodySchema)(value),
  );
  return options === undefined
    ? undefined
    : new SlackOptionsPayload({ body: options, ack: Effect.void });
};

const commandPayload = (
  fields: Readonly<Record<string, string>>,
): SlackCommandPayload | undefined => {
  const decoded = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackCommandBodySchema)({ type: "slash_command", ...fields }),
  );
  return decoded === undefined
    ? undefined
    : new SlackCommandPayload({
        command: decoded.command,
        text: decoded.text,
        body: decoded,
        ack: Effect.void,
      });
};

const respondTo = (
  onInteraction: (interaction: SlackInteractionPayload) => Effect.Effect<unknown, SlackError>,
  interaction: SlackInteractionPayload,
): Effect.Effect<SlackHttpResponse, never> =>
  onInteraction(interaction).pipe(
    Effect.map((result) => (result === undefined ? plain("", 200) : json(result, 200))),
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        yield* Effect.logError("Slack interaction handler failed", cause);
        return plain("", 200);
      }),
    ),
  );

/**
 * Creates a framework-free Slack HTTP handler.
 *
 * Socket Mode users do not need this; it exists for serverless and Worker
 * deployments that receive Events API and Interactivity over HTTP.
 */
export const createSlackHttpHandler = (
  options: SlackHttpHandlerOptions,
): SlackHttpHandler<Mac.Mac> => {
  return Effect.fnUntraced(function* (request: SlackHttpRequest, handlers?: SlackHttpHandlers) {
    const onEvent = handlers?.onEvent ?? options.onEvent;
    const onInteraction = handlers?.onInteraction ?? options.onInteraction;
    const limit = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    if (textEncoder.encode(request.body).byteLength > limit) {
      return plain("Payload Too Large", 413);
    }
    const valid = yield* verifySlackSignature({
      signingSecret: options.signingSecret,
      timestamp: header(request.headers, "x-slack-request-timestamp"),
      signature: header(request.headers, "x-slack-signature"),
      body: request.body,
      now: options.now?.(),
    });
    if (!valid) return plain("invalid signature", 401);

    const parsed = parseBody(request);
    if (parsed === undefined) return plain("invalid payload", 400);

    if (parsed.kind === "command") {
      const command = commandPayload(parsed.value);
      if (command === undefined || onInteraction === undefined) return plain("", 200);
      return yield* respondTo(onInteraction, command);
    }

    const body = Option.getOrUndefined(
      Schema.decodeUnknownOption(SlackHttpPayloadSchema)(parsed.value),
    );
    if (body === undefined) return plain("invalid payload", 400);

    if (body.type === "url_verification") {
      return body.challenge === undefined
        ? plain("invalid challenge", 400)
        : plain(body.challenge, 200);
    }

    if (body.type === "event_callback") {
      const event = Option.getOrUndefined(Schema.decodeUnknownOption(SlackEventSchema)(body.event));
      if (event !== undefined && onEvent !== undefined) {
        yield* Effect.forkDetach(
          onEvent(event).pipe(
            Effect.catchCause((cause) => Effect.logError("Slack event handler failed", cause)),
          ),
        );
      }
      return plain("", 200);
    }

    const interaction = interactionPayload(parsed.value);
    if (interaction === undefined || onInteraction === undefined) return plain("", 200);
    return yield* respondTo(onInteraction, interaction);
  });
};

/** Validates a decoded `block_actions` body. */
export const isSlackBlockActionBody = (
  value: unknown,
): value is typeof SlackBlockActionBodySchema.Type =>
  Option.isSome(Schema.decodeUnknownOption(SlackBlockActionBodySchema)(value));

/** Re-exported so callers can build a Mac layer without importing Effect crypto. */
export const hmacSha256 = MacModule.hmacSha256;
