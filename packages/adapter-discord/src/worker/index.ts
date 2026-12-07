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
export * as Render from "../render/worker";
export * as Rest from "../rest";

import {
  MessageRootClient,
  MessageSessionStore,
  type MessageSessionStoreShape,
  type RequestAdapterClient,
} from "@arona/core";
import { Context, Effect, Layer } from "effect";
import {
  BuildId,
  InteractionsClient,
  type DiscordClientOptions,
  type DiscordClientShape,
  type RegisteredCommand,
  makeDiscordClient,
} from "../client/core";
import { AronaClient } from "../client/facade";
import type { SlashCommandJson } from "../commands/slash-command";
import type { DiscordInteraction } from "../model";
import {
  discordTransportCapabilities,
  type DiscordHttpCapabilities,
} from "@arona/platform-discord";
import { jsonWire } from "../wire/json";

/** A command registered with a Worker client. */
export type WorkerCommand = RegisteredCommand<SlashCommandJson>;

/**
 * The Worker/HTTP client surface.
 *
 * It has interaction routing and lifecycle, but no message-event stream and no
 * `start`: those require the Gateway. The gap is visible in the type rather
 * than hidden behind an empty stream.
 */
export type DiscordWorkerClientShape = DiscordClientShape &
  RequestAdapterClient<"http", DiscordHttpCapabilities, DiscordInteraction>;

/**
 * The Worker/HTTP interactions client service.
 *
 * It shares command, session, root and rendering behavior with the gateway
 * client; only the inbound transport and default wire differ.
 */
export class DiscordWorkerClient extends Context.Service<
  DiscordWorkerClient,
  DiscordWorkerClientShape
>()("@arona/adapter-discord/worker/DiscordWorkerClient") {
  private static readonly build = <R>(
    options: DiscordClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    R
  > =>
    Layer.effectContext(
      Effect.gen(function* () {
        const resolvedSessions = yield* sessions;
        const build = options.build ?? (yield* BuildId);
        const core = makeDiscordClient({ ...options, build, wire: jsonWire }, resolvedSessions);
        const client: DiscordWorkerClientShape = {
          ...core,
          mode: "http",
          capabilities: discordTransportCapabilities.http,
          destroy: core.closeRoots,
        };
        yield* Effect.addFinalizer(() => client.closeRoots);
        return Context.add(
          Context.add(
            Context.add(
              Context.make(DiscordWorkerClient, DiscordWorkerClient.of(client)),
              MessageRootClient,
              client,
            ),
            InteractionsClient,
            client,
          ),
          AronaClient,
          client,
        );
      }),
    );

  /** A resumable client; provide a `MessageSessionStore` layer. */
  static readonly layer = (
    options: DiscordClientOptions = {},
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    MessageSessionStore
  > => DiscordWorkerClient.build(options, MessageSessionStore);

  /** A client without a session store; messages cannot resume. */
  static readonly layerEphemeral = (
    options: DiscordClientOptions = {},
  ): Layer.Layer<DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient> =>
    DiscordWorkerClient.build(options, Effect.undefined);
}

export { AronaClient } from "../client/facade";
export type { AronaClientShape } from "../client/facade";
