import { Reliability } from "@arona/core";
import { Context, Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { slackError, type SlackError } from "./errors";
import { SlackApiResponseSchema } from "./schema";
import type {
  SlackApiResponse,
  SlackOpenViewArguments,
  SlackPostMessageRequest,
  SlackUpdateRequest,
} from "./types";

/** How long one Slack Web API call may wait. */
export const SlackTimeout = Context.Reference<Duration.Duration>(
  "@arona/platform-slack/transport/SlackTimeout",
  { defaultValue: () => Duration.seconds(30) },
);

export interface SlackApiOptions {
  /** Bot token (`xoxb-`) or app-level token (`xapp-`). */
  readonly token: Redacted.Redacted<string>;
  /** Defaults to `https://slack.com/api`. */
  readonly baseUrl?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
  /**
   * Rate-limit-aware retry budget for Web API calls. `maxAttempts: 1`
   * disables retries. Retrying a new message only happens when Slack proves it
   * refused the call; updates and other idempotent calls retry transient
   * failures too.
   */
  readonly retry?: Reliability.RetryPolicy | undefined;
}

/** The low-level form-encoded Web API caller. */
export interface SlackApiShape {
  /**
   * Calls a Slack method, retrying only when the failure proves the provider
   * did not accept the request (a rate limit). Use this for any method.
   */
  readonly call: (
    method: string,
    body: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<SlackApiResponse, SlackError>;
  /**
   * Calls a method that can be replayed safely, such as `chat.update`, and
   * retries transient failures as well as rate limits.
   */
  readonly callIdempotent: (
    method: string,
    body: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<SlackApiResponse, SlackError>;
}

/** The Web API surface Arona uses. */
export interface SlackWebApiShape {
  readonly call: SlackApiShape["call"];
  readonly chat: {
    postMessage(request: SlackPostMessageRequest): Effect.Effect<SlackApiResponse, SlackError>;
    update(request: SlackUpdateRequest): Effect.Effect<SlackApiResponse, SlackError>;
  };
  readonly views: {
    open(request: SlackOpenViewArguments): Effect.Effect<SlackApiResponse, SlackError>;
  };
}

const formBody = (body: Readonly<Record<string, unknown>>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined) continue;
    out[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return out;
};

const operationOf = (method: string): string => `slack/${method}`;

const retryableError = (error: string | undefined): boolean =>
  error === "ratelimited" || error === "request_timeout" || error === "fatal_error";

/**
 * Builds the form-encoded Slack Web API caller.
 *
 * `chat.postMessage` and `chat.update` are the two methods Arona's renderer
 * needs; the generic `call` keeps the door open for commands and files without
 * adding a generated client for every Slack method.
 */
export const makeSlackApi = (
  options: SlackApiOptions & { readonly http: HttpClient.HttpClient },
): SlackApiShape => {
  const baseUrl = options.baseUrl ?? "https://slack.com/api";
  const timeout =
    options.timeout === undefined
      ? Duration.seconds(30)
      : Duration.fromInputUnsafe(options.timeout);

  const retryPolicy = options.retry ?? Reliability.defaultRetryPolicy;

  const callOnce = Effect.fnUntraced(function* (
    method: string,
    body: Readonly<Record<string, unknown>>,
  ) {
    const request = HttpClientRequest.post(`${baseUrl}/${method}`).pipe(
      HttpClientRequest.bearerToken(Redacted.value(options.token)),
      HttpClientRequest.bodyUrlParams(formBody(body)),
    );
    const response = yield* options.http.execute(request).pipe(
      Effect.mapError((cause) =>
        slackError(operationOf(method), `Slack ${method} request failed`, cause, {
          code: "slack/transport",
          repair: "Check network reachability and the Slack API base URL, then retry.",
          retryable: true,
        }),
      ),
    );

    if (response.status === 429) {
      return yield* slackError(operationOf(method), `Slack ${method} was rate limited`, response, {
        code: "slack/rate_limited",
        repair: "Wait for the retry window, then retry the Slack call.",
        retryable: true,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* slackError(
        operationOf(method),
        `Slack ${method} failed with HTTP ${response.status}`,
        response,
        {
          code: "slack/http",
          repair: "Check the Slack API status and the bot token, then retry.",
          retryable: response.status >= 500,
        },
      );
    }

    const json = yield* response.json.pipe(
      Effect.mapError((cause) =>
        slackError(operationOf(method), `Slack ${method} returned invalid JSON`, cause, {
          code: "slack/invalid-response",
          repair: "Retry the Slack call; if it persists, check the API base URL.",
          retryable: true,
        }),
      ),
    );
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(SlackApiResponseSchema)(json));
    if (decoded === undefined) {
      return yield* slackError(
        operationOf(method),
        `Slack ${method} returned an invalid response envelope`,
        json,
        {
          code: "slack/invalid-response",
          repair: "Retry the Slack call; if it persists, check the API base URL.",
          retryable: true,
        },
      );
    }

    if (!decoded.ok) {
      const error = decoded.error ?? "unknown_error";
      return yield* slackError(operationOf(method), `Slack ${method} failed: ${error}`, decoded, {
        code: `slack/${error}`,
        repair: "Check the bot token scopes and the request parameters, then retry the Slack call.",
        retryable: retryableError(error),
      });
    }

    return decoded;
  });

  const attempt = (
    method: string,
    body: Readonly<Record<string, unknown>>,
  ): Effect.Effect<SlackApiResponse, SlackError> =>
    callOnce(method, body).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            slackError(
              operationOf(method),
              `Slack ${method} timed out after ${Duration.toMillis(timeout)}ms`,
              new Error("Slack API timeout"),
              {
                code: "slack/timeout",
                repair:
                  "Increase SlackClientTimeout or check network reachability; the timeout stops the wait, not the remote call.",
                retryable: true,
              },
            ),
          ),
      }),
    );

  /** Retries only when the provider proves it never accepted the request. */
  const call = (
    method: string,
    body: Readonly<Record<string, unknown>>,
  ): Effect.Effect<SlackApiResponse, SlackError> =>
    Reliability.retryTransient(attempt(method, body), {
      policy: retryPolicy,
      isRetryable: Reliability.isRateLimitedError,
    });

  /** Retries transient failures too, for calls that can be replayed. */
  const callIdempotent = (
    method: string,
    body: Readonly<Record<string, unknown>>,
  ): Effect.Effect<SlackApiResponse, SlackError> =>
    Reliability.retryTransient(attempt(method, body), {
      policy: retryPolicy,
      isRetryable: Reliability.isRetryableError,
    });

  return { call, callIdempotent };
};

/** A Web API client as an Effect service. */
const makeWebApi = (api: SlackApiShape): SlackWebApiShape => ({
  call: api.call,
  chat: {
    postMessage: (request) =>
      api.call("chat.postMessage", {
        channel: request.channel,
        ...(request.thread_ts === undefined ? {} : { thread_ts: request.thread_ts }),
        blocks: request.blocks,
        ...(request.text === undefined ? {} : { text: request.text }),
      }),
    update: (request) =>
      api.callIdempotent("chat.update", {
        channel: request.channel,
        ts: request.ts,
        blocks: request.blocks,
        ...(request.text === undefined ? {} : { text: request.text }),
      }),
  },
  views: {
    open: (request) =>
      api.call("views.open", {
        trigger_id: request.trigger_id,
        view: request.view,
      }),
  },
});

/** Provides a Web API client; the caller supplies the HTTP client. */
export const layer = (
  options: SlackApiOptions,
): Layer.Layer<SlackWebApi, never, HttpClient.HttpClient> =>
  Layer.effect(
    SlackWebApi,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const timeout =
        options.timeout === undefined
          ? yield* SlackTimeout
          : Duration.fromInputUnsafe(options.timeout);
      return makeWebApi(makeSlackApi({ ...options, timeout, http }));
    }),
  );

/** Provides a Web API client wired to the platform Fetch HTTP client. */
export const layerFetch = (options: SlackApiOptions): Layer.Layer<SlackWebApi> =>
  layer(options).pipe(Layer.provide(FetchHttpClient.layer));

/** A Web API client as an Effect service. */
export class SlackWebApi extends Context.Service<SlackWebApi, SlackWebApiShape>()(
  "@arona/platform-slack/transport/SlackWebApi",
) {
  static readonly layer = layer;
  static readonly layerFetch = layerFetch;
}
