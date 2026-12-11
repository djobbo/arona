import { Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientModule from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { teamsTransportError, type TeamsTransportError } from "./errors";
import {
  teamsTransportCapabilities,
  TeamsTransport,
  type TeamsTransportShape,
} from "./transport";
import type {
  TeamsActivity,
  TeamsConversationReference,
  TeamsResourceResponse,
} from "./types";

const TeamsResourceResponseSchema = Schema.StructWithRest(
  Schema.Struct({ id: Schema.String }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** Settings for the thin Bot Framework HTTP transport. */
export interface TeamsHttpTransportOptions {
  readonly http: HttpClient.HttpClient;
  /** A Bot Framework access token. Arona never reads or caches credentials. */
  readonly accessToken?: Redacted.Redacted<string> | undefined;
  readonly timeout?: Duration.Input | undefined;
  /** Defaults to `https://smba.trafficmanager.net/teams`. */
  readonly serviceUrl?: string | undefined;
}

const baseUrl = (reference: TeamsConversationReference, fallback: string | undefined): string =>
  (reference.serviceUrl.length > 0 ? reference.serviceUrl : (fallback ?? "")).replace(/\/+$/, "");

const activitiesUrl = (serviceUrl: string, conversationId: string): string =>
  `${serviceUrl}/v3/conversations/${encodeURIComponent(conversationId)}/activities`;

const withAuth = (
  request: HttpClientRequest.HttpClientRequest,
  accessToken: Redacted.Redacted<string> | undefined,
): HttpClientRequest.HttpClientRequest =>
  accessToken === undefined
    ? request
    : HttpClientRequest.bearerToken(Redacted.value(accessToken))(request);

/**
 * Creates a thin Bot Framework transport over `HttpClient`.
 *
 * It implements the two Bot Framework REST calls the renderer needs. It does
 * not authenticate, cache tokens, or open a Bot Framework channel; the caller
 * supplies an access token per deployment.
 */
export const makeTeamsHttpTransport = (
  options: TeamsHttpTransportOptions,
): TeamsTransportShape => {
  const timeout =
    options.timeout === undefined
      ? Duration.seconds(30)
      : Duration.fromInputUnsafe(options.timeout);

  const call = (
    operation: string,
    method: "POST" | "PUT",
    url: string,
    activity: TeamsActivity,
  ): Effect.Effect<TeamsResourceResponse, TeamsTransportError> =>
    Effect.gen(function* () {
      const baseRequest =
        method === "POST" ? HttpClientRequest.post(url) : HttpClientRequest.put(url);
      const request = yield* HttpClientRequest.bodyJson(
        withAuth(baseRequest, options.accessToken),
        activity,
      ).pipe(
        Effect.mapError((cause) =>
          teamsTransportError(operation, "Teams activity could not be encoded", cause, {
            code: "teams/request",
            repair: "Check the activity payload for values JSON cannot encode.",
          }),
        ),
      );

      const response = yield* options.http.execute(request).pipe(
        Effect.mapError((cause) =>
          teamsTransportError(operation, `${operation} request failed`, cause, {
            code: "teams/transport",
            repair: "Check network reachability and the Teams service URL, then retry.",
            retryable: true,
          }),
        ),
      );

      if (response.status < 200 || response.status >= 300) {
        return yield* teamsTransportError(
          operation,
          `${operation} failed with HTTP ${response.status}`,
          response,
          {
            code: "teams/http",
            repair: "Check the Bot Framework token, service URL and conversation id.",
            retryable: response.status >= 500,
          },
        );
      }

      const json = yield* response.json.pipe(
        Effect.mapError((cause) =>
          teamsTransportError(operation, `${operation} returned invalid JSON`, cause, {
            code: "teams/invalid-response",
            repair: "Retry the Teams call; if it persists, check the service URL.",
            retryable: true,
          }),
        ),
      );
      const decoded = Option.getOrUndefined(
        Schema.decodeUnknownOption(TeamsResourceResponseSchema)(json),
      );
      if (decoded === undefined) {
        return yield* teamsTransportError(
          operation,
          `${operation} returned an activity without an id`,
          json,
          {
            code: "teams/invalid-response",
            repair: "Retry the Teams call; if it persists, check the service URL.",
            retryable: true,
          },
        );
      }
      return { id: decoded.id };
    });

  const wire = (
    operation: string,
    method: "POST" | "PUT",
    reference: TeamsConversationReference,
    activityId: string | undefined,
    activity: TeamsActivity,
  ): Effect.Effect<TeamsResourceResponse, TeamsTransportError> => {
    const serviceUrl = baseUrl(reference, options.serviceUrl);
    const collection = activitiesUrl(serviceUrl, reference.conversation.id);
    const url = activityId === undefined ? collection : `${collection}/${encodeURIComponent(activityId)}`;
    return call(operation, method, url, activity).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            teamsTransportError(
              operation,
              `${operation} timed out after ${Duration.toMillis(timeout)}ms`,
              new Error("Teams transport timeout"),
              {
                code: "teams/timeout",
                repair: "Increase the Teams transport timeout or check network reachability.",
                retryable: true,
              },
            ),
          ),
      }),
    );
  };

  return {
    mode: "http",
    capabilities: teamsTransportCapabilities.http,
    sendActivity: (reference, activity) =>
      wire("teams/sendActivity", "POST", reference, undefined, activity),
    updateActivity: (reference, activityId, activity) =>
      wire("teams/updateActivity", "PUT", reference, activityId, activity),
    stop: Effect.void,
  };
};

/** Provides the thin HTTP transport; the caller supplies `HttpClient`. */
export const layer = (
  options: Omit<TeamsHttpTransportOptions, "http"> = {},
): Layer.Layer<TeamsTransport, never, HttpClient.HttpClient> =>
  Layer.effect(
    TeamsTransport,
    Effect.gen(function* () {
      const http = yield* HttpClientModule.HttpClient;
      return makeTeamsHttpTransport({ ...options, http });
    }),
  );
