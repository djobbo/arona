import { Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { GOOGLE_CHAT_BASE_URL, MESSAGE_UPDATE_MASK } from "../constants";
import { GoogleChatMessage, type GoogleChatMessagePayload, type GoogleChatThread } from "../schema";
import { googleChatTransportError, type GoogleChatTransportError } from "./errors";
import { GoogleChatTransport } from "./transport";
import type {
  GoogleChatSendRequest,
  GoogleChatTransportShape,
  GoogleChatUpdateRequest,
} from "./types";

/** Options for the thin HTTP adapter. The caller supplies an access token. */
export interface GoogleChatHttpOptions {
  /** An OAuth 2.0 access token with the `chat.messages` or `chat.bot` scope. */
  readonly token: Redacted.Redacted<string>;
  /** Defaults to `https://chat.googleapis.com/v1`. */
  readonly baseUrl?: string | undefined;
  /** How long one Chat API call may wait. Defaults to 30 seconds. */
  readonly timeout?: Duration.Input | undefined;
}

/** Options for constructing an HTTP transport from an existing client. */
export interface GoogleChatHttpTransportOptions extends GoogleChatHttpOptions {
  readonly http: HttpClient.HttpClient;
}

const trimBaseUrl = (baseUrl: string): string => baseUrl.replace(/\/+$/, "");

const operationError = (
  operation: string,
  message: string,
  cause: unknown,
  options: {
    readonly code?: string | undefined;
    readonly retryable?: boolean | undefined;
  } = {},
): GoogleChatTransportError =>
  googleChatTransportError(operation, message, cause, {
    code: options.code ?? "google-chat/transport",
    repair: "Check the access token, the Chat API scopes, and network reachability, then retry.",
    retryable: options.retryable ?? true,
  });

const decodeMessage = (
  operation: string,
  json: Schema.Json,
): Effect.Effect<GoogleChatMessage, GoogleChatTransportError> => {
  const message = Option.getOrUndefined(Schema.decodeUnknownOption(GoogleChatMessage)(json));
  return message === undefined
    ? Effect.fail(
        operationError(operation, "Google Chat returned an invalid message resource", json, {
          code: "google-chat/invalid-response",
          retryable: false,
        }),
      )
    : Effect.succeed(message);
};

const withTimeout = <A, E>(
  effect: Effect.Effect<A, E>,
  timeout: Duration.Input | undefined,
): Effect.Effect<A, E | GoogleChatTransportError> =>
  timeout === undefined
    ? effect
    : effect.pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              operationError("timeout", "Google Chat request timed out", new Error("timeout"), {
                code: "google-chat/timeout",
                retryable: true,
              }),
            ),
        }),
      );

const execute = (
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  operation: string,
  timeout: Duration.Input | undefined,
): Effect.Effect<GoogleChatMessage, GoogleChatTransportError> =>
  Effect.gen(function* () {
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.mapError((cause) =>
          operationError(operation, `Google Chat ${operation} request failed`, cause),
        ),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* operationError(
        operation,
        `Google Chat ${operation} failed with HTTP ${response.status}`,
        new Error(`Google Chat HTTP ${response.status}`),
        {
          code:
            response.status === 401 || response.status === 403
              ? "google-chat/auth"
              : "google-chat/http",
          retryable: response.status >= 500,
        },
      );
    }
    const json = yield* response.json.pipe(
      Effect.mapError((cause) =>
        operationError(operation, `Google Chat ${operation} returned an unreadable body`, cause, {
          code: "google-chat/invalid-response",
        }),
      ),
    );
    return yield* decodeMessage(operation, json);
  }).pipe((effect) => withTimeout(effect, timeout));

const encodeBody = (
  operation: string,
  message: GoogleChatMessagePayload & { readonly thread?: GoogleChatThread },
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<HttpClientRequest.HttpClientRequest, GoogleChatTransportError> =>
  HttpClientRequest.bodyJson(message)(request).pipe(
    Effect.mapError((cause) =>
      operationError(operation, "Google Chat request body could not be encoded", cause, {
        code: "google-chat/encode",
        retryable: false,
      }),
    ),
  );

/**
 * Builds the thin HTTP adapter.
 *
 * Authentication and token refresh live outside this package: pass a
 * `Redacted` access token obtained from a service account or workload
 * identity. No Google SDK is required.
 */
export const makeGoogleChatHttpTransport = (
  options: GoogleChatHttpTransportOptions,
): GoogleChatTransportShape => {
  const baseUrl = trimBaseUrl(options.baseUrl ?? GOOGLE_CHAT_BASE_URL);
  const timeout = options.timeout ?? Duration.seconds(30);

  const send = (
    request: GoogleChatSendRequest,
  ): Effect.Effect<GoogleChatMessage, GoogleChatTransportError> => {
    const base = HttpClientRequest.post(`${baseUrl}/${request.space}/messages`).pipe(
      HttpClientRequest.bearerToken(options.token),
    );
    let prepared = base;
    if (request.messageReplyOption !== undefined) {
      prepared = HttpClientRequest.setUrlParam(
        "messageReplyOption",
        request.messageReplyOption,
      )(prepared);
    }
    if (request.requestId !== undefined) {
      prepared = HttpClientRequest.setUrlParam("requestId", request.requestId)(prepared);
    }
    const body = {
      ...request.message,
      ...(request.thread === undefined ? {} : { thread: request.thread }),
    };
    return encodeBody("send", body, prepared).pipe(
      Effect.flatMap((encoded) => execute(options.http, encoded, "send", timeout)),
    );
  };

  const update = (
    request: GoogleChatUpdateRequest,
  ): Effect.Effect<GoogleChatMessage, GoogleChatTransportError> => {
    const base = HttpClientRequest.patch(`${baseUrl}/${request.messageName}`).pipe(
      HttpClientRequest.bearerToken(options.token),
      HttpClientRequest.setUrlParam("updateMask", request.updateMask ?? MESSAGE_UPDATE_MASK),
    );
    return encodeBody("update", request.message, base).pipe(
      Effect.flatMap((encoded) => execute(options.http, encoded, "update", timeout)),
    );
  };

  return { send, update };
};

/** Builds a transport layer from the Effect HTTP client in context. */
export const layerGoogleChatHttpTransport = (
  options: GoogleChatHttpOptions,
): Layer.Layer<GoogleChatTransport, never, HttpClient.HttpClient> =>
  Layer.effect(
    GoogleChatTransport,
    Effect.map(HttpClient.HttpClient, (http) => makeGoogleChatHttpTransport({ ...options, http })),
  );

/** The HTTP transport constructor and layer. */
export const GoogleChatHttpTransport = {
  make: makeGoogleChatHttpTransport,
  layer: layerGoogleChatHttpTransport,
} as const;
