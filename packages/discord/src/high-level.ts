import { Store, type MessageSessionStore } from "@arona/core";
import { Effect, Layer, Option } from "effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Socket from "effect/socket/Socket";
import type { DiscordBot, DiscordBotOptions } from "./bot";
import { clientOptionsOf } from "./bot";
import { type DiscordSharedServices } from "./client/core";
import type { ImplementedSlashCommand } from "./commands/slash-command";
import { DiscordGatewayClient, type DiscordGatewayClientShape } from "./gateway/client";
import { gatewayError, type GatewayError } from "@arona/transport-discord";
import { DiscordWorkerClient } from "./worker";
import type { GatewayTransport, HttpTransport } from "./transport";

/** Services a gateway runtime exposes. */
export type DiscordGatewayServices = DiscordGatewayClient | DiscordSharedServices;

/**
 * Builds the concrete gateway client layer.
 *
 * Requires a `MessageSessionStore`; use `DiscordGatewayClient.layerFromTransportEphemeral`
 * directly when messages should not resume.
 */
export const layerGateway = <Commands extends readonly ImplementedSlashCommand[], R>(
  value: DiscordBot<Commands>,
  transport: GatewayTransport<R>,
  options: DiscordBotOptions = {},
): Layer.Layer<DiscordGatewayServices, never, R | MessageSessionStore> => {
  const client = DiscordGatewayClient.layerFromTransport(clientOptionsOf(value, options));
  return client.pipe(Layer.provide(transport.layer));
};

/**
 * Builds a Discord client layer from a bot and a transport value.
 *
 * The result exposes the services every transport shares: `AronaClient`,
 * `MessageRootClient` and `InteractionsClient`. Narrow on `AronaClient.mode`
 * for gateway-only fields such as `events`, `messages` and `start`.
 *
 * Use `layerGateway` or `layerHttp` when the concrete client class is needed.
 */
export const layer = (
  value: DiscordBot<readonly ImplementedSlashCommand[]>,
  transport: GatewayTransport | HttpTransport,
  options: DiscordBotOptions = {},
): Layer.Layer<
  DiscordSharedServices,
  never,
  MessageSessionStore | HttpClient.HttpClient | Socket.WebSocketConstructor
> => {
  const clientOptions = clientOptionsOf(value, options);
  if (transport.mode === "gateway") {
    return DiscordGatewayClient.sharedLayerFromTransport(clientOptions).pipe(
      Layer.provide(transport.layer),
    );
  }
  return DiscordWorkerClient.sharedLayerFromTransport(clientOptions).pipe(
    Layer.provide(transport.layer),
  );
};

export type { DiscordSharedServices } from "./client/core";
export { layerHttp } from "./worker";
export type { DiscordWorkerServices } from "./worker";

/** Everything a runnable gateway program needs. */
export interface DiscordProgramOptions<R, E = never> {
  readonly transport: GatewayTransport<R>;
  /** A runtime profile such as `Discord.runtime.node`. */
  readonly runtime: Layer.Layer<R, never, never>;
  /** Defaults to an in-memory store. Provide a durable store in production. */
  readonly store?: Layer.Layer<MessageSessionStore, E, never> | undefined;
  readonly build?: Option.Option<string> | undefined;
  readonly clientId?: string | undefined;
  readonly devGuildId?: Option.Option<string> | undefined;
  /**
   * Runs before `start`. Fork message streams or other subscriptions here so
   * they are active before the gateway begins dispatching.
   */
  readonly setup?: ((client: DiscordGatewayClientShape) => Effect.Effect<void>) | undefined;
}

/**
 * The standard long-lived gateway program.
 *
 * It logs in, starts the client, logs the ready user and stays alive. The
 * caller still chooses the runtime, transport and store.
 *
 * ```ts
 * NodeRuntime.runMain(
 *   Discord.program(counterBot, {
 *     transport: Discord.transport.gateway({ token, intents: [Intent.Guilds] }),
 *     runtime: Discord.runtime.node,
 *     clientId,
 *     store: Store.memory(),
 *   }),
 * );
 * ```
 */
export const program = <Commands extends readonly ImplementedSlashCommand[], R, E = never>(
  value: DiscordBot<Commands>,
  options: DiscordProgramOptions<R, E>,
): Effect.Effect<never, GatewayError | E> => {
  const clientLayer = layerGateway(value, options.transport, {
    ...(options.build === undefined ? {} : { build: options.build }),
    ...(options.clientId === undefined ? {} : { clientId: options.clientId }),
    ...(options.devGuildId === undefined ? {} : { devGuildId: options.devGuildId }),
  }).pipe(Layer.provide(options.store ?? Store.memory()), Layer.provide(options.runtime));

  return Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;
    if (options.setup !== undefined) {
      yield* options.setup(client);
    }
    yield* client.start;
    const user = yield* Effect.fromOption(client.user).pipe(
      Effect.mapError(() => gatewayError("Gateway started without a user")),
    );
    yield* Effect.log(`Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(Effect.provide(clientLayer));
};
