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
export * as Render from "../render";
export * as Rest from "../rest";

import { MessageRootClient, MessageSessionStore, type MessageSessionStoreShape } from "@arona/core";
import { Context, Effect, Layer, Option } from "effect";
import {
  BuildId,
  type DiscordClientOptions,
  type DiscordClientShape,
  type RegisteredCommand,
  makeDiscordClient,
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
  private static readonly build = <R>(
    options: DiscordWorkerClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<DiscordWorkerClient | MessageRootClient, never, R> =>
    Layer.effectContext(
      Effect.gen(function* () {
        const resolvedSessions = yield* sessions;
        const build = options.build ?? (yield* BuildId);
        const client = makeDiscordClient(
          { ...options, build, wire: options.wire ?? jsonWire },
          resolvedSessions,
        );
        yield* Effect.addFinalizer(() => client.closeRoots);
        return Context.add(
          Context.make(DiscordWorkerClient, DiscordWorkerClient.of(client)),
          MessageRootClient,
          client,
        );
      }),
    );

  /** A resumable client; provide a `MessageSessionStore` layer. */
  static readonly layer = (
    options: DiscordWorkerClientOptions = { build: Option.none() },
  ): Layer.Layer<DiscordWorkerClient | MessageRootClient, never, MessageSessionStore> =>
    DiscordWorkerClient.build(options, MessageSessionStore);

  /** A client without a session store; messages cannot resume. */
  static readonly layerEphemeral = (
    options: DiscordWorkerClientOptions = { build: Option.none() },
  ): Layer.Layer<DiscordWorkerClient | MessageRootClient> =>
    DiscordWorkerClient.build(options, Effect.undefined);
}

export { DiscordWorkerClient as WorkerClient };
