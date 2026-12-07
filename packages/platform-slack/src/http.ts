import { Clock, Effect, Option, Result, Redacted, Schema } from "effect";
import type * as Mac from "effect/crypto/Mac";
import * as MacModule from "effect/crypto/Mac";
import { Hex } from "effect/encoding";
import { slackError, type SlackError } from "./errors";
import { SlackActionBodySchema, SlackEventSchema, SlackHttpPayloadSchema } from "./schema";
import type { SlackActionBody, SlackEvent } from "./types";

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
    | ((body: SlackActionBody) => Effect.Effect<unknown, SlackError>)
    | undefined;
  /** Milliseconds since the epoch. Defaults to the Effect clock. */
  readonly now?: (() => number) | undefined;
}

/**
 * Callbacks for one request.
 *
 * A transport is often built before the adapter that routes its interactions,
 * so the handler accepts callbacks per call. Per-call callbacks override the
 * ones supplied to `createSlackHttpHandler`.
 */
export interface SlackHttpHandlers {
  readonly onEvent?: ((event: SlackEvent) => Effect.Effect<void, SlackError>) | undefined;
  readonly onInteraction?:
    | ((body: SlackActionBody) => Effect.Effect<unknown, SlackError>)
    | undefined;
}

/** A verified Slack HTTP receiver. */
export interface SlackHttpHandler<R = never> {
  (
    request: SlackHttpRequest,
    handlers?: SlackHttpHandlers,
  ): Effect.Effect<SlackHttpResponse, SlackError, R>;
}

const parseBody = (request: SlackHttpRequest): unknown => {
  const contentType = header(request.headers, "content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(request.body);
    const payload = form.get("payload");
    if (payload !== null) {
      try {
        return JSON.parse(payload);
      } catch {
        return undefined;
      }
    }
    return { type: "slash_command", command: form.get("command") };
  }
  try {
    return JSON.parse(request.body);
  } catch {
    return undefined;
  }
};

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
    const valid = yield* verifySlackSignature({
      signingSecret: options.signingSecret,
      timestamp: header(request.headers, "x-slack-request-timestamp"),
      signature: header(request.headers, "x-slack-signature"),
      body: request.body,
      now: options.now?.(),
    });
    if (!valid) return plain("invalid signature", 401);

    const body = Option.getOrUndefined(
      Schema.decodeUnknownOption(SlackHttpPayloadSchema)(parseBody(request)),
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

    const interaction = Option.getOrUndefined(Schema.decodeOption(SlackActionBodySchema)(body));
    if (interaction !== undefined) {
      if (onInteraction === undefined) return plain("", 200);
      const result = yield* onInteraction(interaction).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* Effect.logError("Slack interaction handler failed", cause);
            return undefined;
          }),
        ),
      );
      return result === undefined ? plain("", 200) : json(result, 200);
    }

    return plain("", 200);
  });
};

/** Validates a decoded `block_actions` body. */
export const isSlackBlockActionBody = (
  value: unknown,
): value is SlackActionBody & { readonly type: "block_actions" } => {
  const body = Option.getOrUndefined(Schema.decodeUnknownOption(SlackActionBodySchema)(value));
  return body !== undefined && body.type === "block_actions";
};

/** Re-exported so callers can build a Mac layer without importing Effect crypto. */
export const hmacSha256 = MacModule.hmacSha256;
