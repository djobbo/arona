/**
 * Worker entry for Discord bots.
 *
 * Same components, commands, and HTTP handler as the Node entry, without the
 * gateway client or Resvg. Render with `mountJsonMessage` or `jsonWire`.
 */
export * from "../public";

export { jsonWire } from "../wire/json";
export { mountJsonMessage, mountJsonSessionMessage } from "../render/worker";
export type { MountJsonMessageOptions, WorkerSessionMountOptions } from "../render/worker";

import { Context, Effect, Layer, Option } from "effect";
import {
  type DiscordClientOptions,
  type DiscordClientShape,
  type RegisteredCommand,
  makeDiscordClient,
  sessionStoreFromContext,
} from "../client/core";
import type { SlashCommandJson } from "../commands/slash-command";
import type { DiscordWire } from "../wire";
import { jsonWire } from "../wire/json";

/** Registration JSON for the Worker profile. */
export type WorkerCommandJson = SlashCommandJson;

/** A command registered with a Worker client. */
export type WorkerCommand = RegisteredCommand<SlashCommandJson>;

export interface DiscordWorkerClientOptions extends DiscordClientOptions {
  readonly wire?: DiscordWire | undefined;
}

/**
 * The Worker/HTTP interactions client service.
 *
 * It shares command, session, root and rendering behavior with the gateway
 * client; only the inbound transport and default wire differ.
 */
export class DiscordWorkerClient extends Context.Service<DiscordWorkerClient, DiscordClientShape>()(
  "@arona/platform-discord/DiscordWorkerClient",
) {
  static readonly layer = (
    options: DiscordWorkerClientOptions = { build: Option.none() },
  ): Layer.Layer<DiscordWorkerClient> =>
    Layer.effect(
      DiscordWorkerClient,
      Effect.gen(function* () {
        const sessions = yield* sessionStoreFromContext;
        const client = makeDiscordClient({ ...options, wire: options.wire ?? jsonWire }, sessions);
        yield* Effect.addFinalizer(() => client.closeRoots);
        return client;
      }),
    );
}
