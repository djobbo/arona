import { DiscordConfig, DiscordREST, DiscordRESTMemoryLive } from "dfx";
import type { DiscordRESTError } from "dfx/DiscordREST";
import * as Discord from "dfx/types";
import { CodedErrorFields } from "@arona/core";
import { Context, Duration, Effect, Layer, Redacted, Schema } from "effect";
import type { HttpClient } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

/** A Components V2 component as it appears on the wire. */
export type DiscordComponent = Record<string, unknown> & { readonly type: number };

/** An uploaded file's bytes or text. */
export type AttachmentData = string | Uint8Array | ArrayBuffer | Blob;

/** An uploaded file plus the `attachment://` URL that refers to it. */
export interface MessageAttachment {
  readonly name: string;
  readonly data: AttachmentData;
  readonly description?: string | undefined;
}

/**
 * How long one Discord REST call may wait before it fails.
 *
 * One value covers every call path to Discord. Override it at composition with
 * `DiscordRest.layerFetch({ timeout })` or by providing this reference; the default
 * is a conservative guess until a production latency baseline exists.
 */
export const DiscordRestTimeout = Context.Reference<Duration.Duration>(
  "@arona/platform-discord/transport/rest/DiscordRestTimeout",
  { defaultValue: () => Duration.seconds(30) },
);

/** The subset of the Discord REST API Arona needs. */
export interface DiscordRestOptions {
  /** Bot token. Pass a `Config.Redacted` value directly. */
  readonly token: Redacted.Redacted<string>;
  /** Defaults to `https://discord.com/api/v10`. */
  readonly apiBase?: string | undefined;
  /** Overrides the provider timeout for every call made by this client. */
  readonly timeout?: Duration.Input | undefined;
}

/** A message or interaction response payload from the renderer. */
export interface DiscordPayload {
  readonly content?: string | null | undefined;
  readonly components?: ReadonlyArray<DiscordComponent> | null | undefined;
  readonly flags?: number | null | undefined;
  readonly allowed_mentions?: Discord.MessageAllowedMentionsRequest | null | undefined;
  readonly attachments?: ReadonlyArray<Discord.MessageAttachmentRequest> | null | undefined;
  readonly files?: ReadonlyArray<MessageAttachment> | undefined;
  readonly message_reference?: Discord.MessageReferenceRequest | null | undefined;
  /** Return the created message from an interaction callback. */
  readonly withResponse?: boolean | undefined;
}

/** A REST operation failed. */
export class DiscordRestError extends Schema.TaggedError<
  DiscordRestError,
  { readonly brand: unique symbol }
>()("DiscordRestError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  ...CodedErrorFields,
}) {}

const attachmentBody = (
  payload: DiscordPayload,
): Omit<DiscordPayload, "files" | "withResponse"> => {
  const { files, withResponse: _withResponse, ...rest } = payload;
  if (files === undefined || files.length === 0) return rest;
  return {
    ...rest,
    attachments: files.map((file, index) => ({
      id: String(index),
      filename: file.name,
      ...(file.description === undefined ? {} : { description: file.description }),
    })),
  };
};

const toFile = (attachment: MessageAttachment): File => {
  const data = attachment.data;
  const bytes =
    typeof data === "string"
      ? new TextEncoder().encode(data)
      : data instanceof Blob
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : Uint8Array.from(data);
  return new File([bytes], attachment.name);
};

const restLayer = (
  options: DiscordRestOptions,
): Layer.Layer<DiscordREST, never, HttpClient.HttpClient> =>
  DiscordRESTMemoryLive.pipe(
    Layer.provide(
      DiscordConfig.layer({
        token: options.token,
        ...(options.apiBase === undefined ? {} : { rest: { baseUrl: options.apiBase } }),
      }),
    ),
  );

/** The Effect-native Discord REST surface used by Arona. */
export interface DiscordRestShape {
  editChannelMessage(
    channelId: string,
    messageId: string,
    payload: DiscordPayload,
  ): Effect.Effect<unknown, DiscordRestError>;
  editOriginal(
    applicationId: string,
    interactionToken: string,
    payload: DiscordPayload,
  ): Effect.Effect<unknown, DiscordRestError>;
  followUp(
    applicationId: string,
    interactionToken: string,
    payload: DiscordPayload,
  ): Effect.Effect<unknown, DiscordRestError>;
  createMessage(
    channelId: string,
    payload: DiscordPayload,
  ): Effect.Effect<unknown, DiscordRestError>;
  updateMessage(
    channelId: string,
    messageId: string,
    payload: DiscordPayload,
  ): Effect.Effect<unknown, DiscordRestError>;
  createInteractionResponse(
    interactionId: string,
    interactionToken: string,
    body: unknown,
    withResponse?: boolean,
  ): Effect.Effect<unknown, DiscordRestError>;
  bulkSetApplicationCommands(
    applicationId: string,
    commands: ReadonlyArray<unknown>,
  ): Effect.Effect<Discord.BulkSetApplicationCommands200, DiscordRestError>;
  bulkSetGuildApplicationCommands(
    applicationId: string,
    guildId: string,
    commands: ReadonlyArray<unknown>,
  ): Effect.Effect<Discord.BulkSetGuildApplicationCommands200, DiscordRestError>;
  getGuild(guildId: string): Effect.Effect<Discord.GuildWithCountsResponse, DiscordRestError>;
  readonly getGatewayUrl: Effect.Effect<string, DiscordRestError>;
  readonly getBotGateway: Effect.Effect<Discord.GatewayBotResponse, DiscordRestError>;
  getChannel(channelId: string): Effect.Effect<Discord.GetChannel200, DiscordRestError>;
  getUser(userId: string): Effect.Effect<Discord.UserResponse, DiscordRestError>;
}

/**
 * Interaction tokens are bearer credentials in a path segment.
 *
 * Effect's HTTP errors redact headers and query parameters, but the paths
 * `/webhooks/<application>/<token>/...` and
 * `/interactions/<interaction>/<token>/...` are not redacted. Arona wraps the
 * provider error in a `cause` that logs and telemetry preserve, so the path
 * token is removed before the error leaves this boundary. Only the textual
 * message is kept: retaining the provider object would keep the unredacted
 * request reachable through its `request` property.
 */
const redactInteractionToken = (text: string): string =>
  text
    .replace(/(\/webhooks\/[^/\s]+\/)[^/\s]+/g, "$1<redacted>")
    .replace(/(\/interactions\/[^/\s]+\/)[^/\s]+/g, "$1<redacted>");

const redactedCause = (cause: unknown): Error =>
  new Error(redactInteractionToken(cause instanceof Error ? cause.message : String(cause)));

const makeRest = (): Effect.Effect<DiscordRestShape, never, DiscordREST> =>
  Effect.gen(function* () {
    const rest = yield* DiscordREST;
    const timeout = yield* DiscordRestTimeout;

    const run = <A>(
      operation: string,
      effect: Effect.Effect<A, DiscordRESTError>,
    ): Effect.Effect<A, DiscordRestError> =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new DiscordRestError({
              operation,
              message: `Discord REST operation ${operation} failed`,
              cause: redactedCause(cause),
              code: "discord/rest",
              repair: "Check the bot token, permissions and API base, then retry.",
            }),
        ),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new DiscordRestError({
                operation,
                message: `Discord REST operation ${operation} timed out after ${Duration.toMillis(timeout)}ms`,
                cause: new Error("Discord REST timeout"),
                code: "discord/rest-timeout",
                repair:
                  "Increase DiscordRestTimeout or check network reachability; the timeout stops the wait, not the remote call.",
              }),
            ),
        }),
      );

    const withFiles = <A>(
      files: ReadonlyArray<MessageAttachment> | undefined,
      effect: Effect.Effect<A, DiscordRESTError>,
    ): Effect.Effect<A, DiscordRESTError> =>
      files === undefined || files.length === 0
        ? effect
        : rest.withFiles(files.map(toFile))(effect);

    return {
      editChannelMessage: (channelId, messageId, payload) =>
        run(
          "editChannelMessage",
          withFiles(
            payload.files,
            rest.updateMessage(
              channelId,
              messageId,
              attachmentBody(payload) as Discord.MessageEditRequestPartial,
            ),
          ),
        ),
      editOriginal: (applicationId, interactionToken, payload) =>
        run(
          "editOriginal",
          withFiles(
            payload.files,
            rest.updateOriginalWebhookMessage(applicationId, interactionToken, {
              params: { with_components: true },
              payload: attachmentBody(payload) as Discord.IncomingWebhookUpdateRequestPartial,
            }),
          ),
        ),
      followUp: (applicationId, interactionToken, payload) =>
        run(
          "followUp",
          withFiles(
            payload.files,
            rest.executeWebhook(applicationId, interactionToken, {
              params: { wait: true, with_components: true },
              payload: attachmentBody(payload) as Discord.ExecuteWebhookRequest,
            }),
          ),
        ),
      createMessage: (channelId, payload) =>
        run(
          "createMessage",
          withFiles(
            payload.files,
            rest.createMessage(channelId, attachmentBody(payload) as Discord.MessageCreateRequest),
          ),
        ),
      updateMessage: (channelId, messageId, payload) =>
        run(
          "updateMessage",
          withFiles(
            payload.files,
            rest.updateMessage(
              channelId,
              messageId,
              attachmentBody(payload) as Discord.MessageEditRequestPartial,
            ),
          ),
        ),
      createInteractionResponse: (interactionId, interactionToken, body, withResponse = false) =>
        Effect.suspend(() => {
          const callback = body as {
            readonly data?: DiscordPayload;
            readonly [key: string]: unknown;
          };
          const files = callback.data?.files ?? [];
          const data = callback.data === undefined ? undefined : attachmentBody(callback.data);
          const payload = {
            ...callback,
            ...(data === undefined ? {} : { data }),
          } as Discord.CreateInteractionResponseRequest;
          return run(
            "createInteractionResponse",
            withFiles(
              files,
              rest.createInteractionResponse(interactionId, interactionToken, {
                params: { with_response: withResponse },
                payload,
              }),
            ),
          );
        }),
      bulkSetApplicationCommands: (applicationId, commands) =>
        run(
          "bulkSetApplicationCommands",
          rest.bulkSetApplicationCommands(
            applicationId,
            commands as Discord.BulkSetApplicationCommandsRequest,
          ),
        ),
      bulkSetGuildApplicationCommands: (applicationId, guildId, commands) =>
        run(
          "bulkSetGuildApplicationCommands",
          rest.bulkSetGuildApplicationCommands(
            applicationId,
            guildId,
            commands as Discord.BulkSetGuildApplicationCommandsRequest,
          ),
        ),
      getGuild: (guildId) => run("getGuild", rest.getGuild(guildId)),
      getGatewayUrl: run("getGatewayUrl", rest.getGateway()).pipe(
        Effect.map((gateway) => gateway.url),
      ),
      getBotGateway: run("getBotGateway", rest.getBotGateway()),
      getChannel: (channelId) => run("getChannel", rest.getChannel(channelId)),
      getUser: (userId) => run("getUser", rest.getUser(userId)),
    };
  });

/**
 * The Discord REST client as an Effect service.
 *
 * The layer owns the dfx rate-limit buckets and HTTP client; callers only see
 * Effect-returning methods.
 */
export class DiscordRest extends Context.Service<DiscordRest, DiscordRestShape>()(
  "@arona/platform-discord/transport/rest/DiscordRest",
) {
  /** Provides a REST client; the caller supplies the HTTP client. */
  static readonly layer = (
    options: DiscordRestOptions,
  ): Layer.Layer<DiscordRest, never, HttpClient.HttpClient> => {
    const build =
      options.timeout === undefined
        ? makeRest()
        : makeRest().pipe(
            Effect.provideService(DiscordRestTimeout, Duration.fromInputUnsafe(options.timeout)),
          );
    return Layer.effect(DiscordRest, build).pipe(Layer.provide(restLayer(options)));
  };

  /** Provides a REST client wired to the platform Fetch HTTP client. */
  static readonly layerFetch = (options: DiscordRestOptions): Layer.Layer<DiscordRest> =>
    DiscordRest.layer(options).pipe(Layer.provide(FetchHttpClient.layer));
}
