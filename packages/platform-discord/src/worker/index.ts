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
export * as Commands from "../commands/reload-commands";
export * as Interactions from "../http";
export * as Render from "../render/worker";
export * as Rest from "../rest";

import { MessageRootClient, MessageSessionStore, type MessageSessionStoreShape } from "@arona/core";
import { Context, Effect, Layer } from "effect";
import {
  BuildId,
  InteractionsClient,
  type DiscordClientOptions,
  type DiscordClientShape,
  type RegisteredCommand,
  makeDiscordClient,
} from "../client/core";
import type { SlashCommandJson } from "../commands/slash-command";
import { jsonWire } from "../wire/json";

/** Registration JSON for the Worker profile. */
export type WorkerCommandJson = SlashCommandJson;

/** A command registered with a Worker client. */
export type WorkerCommand = RegisteredCommand<SlashCommandJson>;

export type DiscordWorkerClientOptions = DiscordClientOptions;

/**
 * The Worker/HTTP interactions client service.
 *
 * It shares command, session, root and rendering behavior with the gateway
 * client; only the inbound transport and default wire differ.
 */
export class DiscordWorkerClient extends Context.Service<DiscordWorkerClient, DiscordClientShape>()(
  "@arona/platform-discord/DiscordWorkerClient",
) {
  private static readonly build = <R>(
    options: DiscordWorkerClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<DiscordWorkerClient | MessageRootClient | InteractionsClient, never, R> =>
    Layer.effectContext(
      Effect.gen(function* () {
        const resolvedSessions = yield* sessions;
        const build = options.build ?? (yield* BuildId);
        const client = makeDiscordClient({ ...options, build, wire: jsonWire }, resolvedSessions);
        yield* Effect.addFinalizer(() => client.closeRoots);
        return Context.add(
          Context.add(
            Context.make(DiscordWorkerClient, DiscordWorkerClient.of(client)),
            MessageRootClient,
            client,
          ),
          InteractionsClient,
          client,
        );
      }),
    );

  /** A resumable client; provide a `MessageSessionStore` layer. */
  static readonly layer = (
    options: DiscordWorkerClientOptions = {},
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient,
    never,
    MessageSessionStore
  > => DiscordWorkerClient.build(options, MessageSessionStore);

  /** A client without a session store; messages cannot resume. */
  static readonly layerEphemeral = (
    options: DiscordWorkerClientOptions = {},
  ): Layer.Layer<DiscordWorkerClient | MessageRootClient | InteractionsClient> =>
    DiscordWorkerClient.build(options, Effect.undefined);
}

export { DiscordWorkerClient as WorkerClient };
