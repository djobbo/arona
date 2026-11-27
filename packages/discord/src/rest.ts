import { credentials, Services } from "@distilled.cloud/discord";
import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

/** The subset of the Discord REST API Arona needs for HTTP interactions. */
export interface DiscordRestOptions {
  readonly token: string;
  /** Defaults to `https://discord.com/api/v10`. */
  readonly apiBase?: string | undefined;
}

/** A message or interaction response payload from the renderer. */
export interface DiscordPayload {
  readonly content?: string | undefined;
  readonly components?: ReadonlyArray<unknown> | undefined;
  readonly files?: ReadonlyArray<unknown> | undefined;
  readonly flags?: number | undefined;
  readonly [key: string]: unknown;
}

/** Throws when a payload needs multipart upload, which HTTP mode lacks. */
export const assertJsonPayload = (payload: DiscordPayload): void => {
  if (payload.files !== undefined && payload.files.length > 0) {
    throw new Error(
      "HTTP interaction messages with file attachments are not supported yet; use multiple components or a URL",
    );
  }
};

const bodyOf = (payload: DiscordPayload): DiscordPayload => {
  assertJsonPayload(payload);
  const { files: _files, ...rest } = payload;
  return rest;
};

/**
 * Discord REST over `@distilled.cloud/discord`.
 *
 * Distilled supplies the generated request/response types, auth, retries,
 * rate-limit handling, and Discord's error envelope. Arona keeps the payload
 * conversion and the Worker-safe JSON rules.
 */
export class DiscordRest {
  readonly #runtime: ManagedRuntime.ManagedRuntime<any, never>;
  #closed = false;

  constructor(options: DiscordRestOptions) {
    const layer = Layer.mergeAll(
      FetchHttpClient.layer,
      credentials({
        token: Redacted.make(options.token),
        tokenType: "Bot",
        ...(options.apiBase === undefined ? {} : { apiBaseUrl: options.apiBase }),
      }),
    );
    this.#runtime = ManagedRuntime.make(layer) as never;
  }

  async #request<A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> {
    if (this.#closed) throw new Error("DiscordRest is closed");
    return this.#runtime.runPromise(effect as never) as Promise<A>;
  }

  editChannelMessage(
    channelId: string,
    messageId: string,
    payload: DiscordPayload,
  ): Promise<unknown> {
    return this.#request(
      Services.discord.updateMessage({
        channel_id: channelId,
        message_id: messageId,
        ...bodyOf(payload),
      } as never),
    );
  }

  editOriginal(
    applicationId: string,
    interactionToken: string,
    payload: DiscordPayload,
  ): Promise<unknown> {
    return this.#request(
      Services.discord.updateOriginalWebhookMessage({
        webhook_id: applicationId,
        webhook_token: interactionToken,
        with_components: true,
        ...bodyOf(payload),
      } as never),
    );
  }

  followUp(
    applicationId: string,
    interactionToken: string,
    payload: DiscordPayload,
  ): Promise<unknown> {
    return this.#request(
      Services.discord.executeWebhook({
        webhook_id: applicationId,
        webhook_token: interactionToken,
        wait: true,
        with_components: true,
        body: bodyOf(payload) as never,
      }),
    );
  }

  createInteractionResponse(
    interactionId: string,
    interactionToken: string,
    body: unknown,
    withResponse = false,
  ): Promise<unknown> {
    return this.#request(
      Services.discord.createInteractionResponse({
        interaction_id: interactionId,
        interaction_token: interactionToken,
        with_response: withResponse,
        body: body as never,
      }),
    );
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    return this.#runtime.dispose();
  }
}
