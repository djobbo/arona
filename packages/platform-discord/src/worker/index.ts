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
import { Context, Effect, Layer, type Scope } from "effect";
import type { Option } from "effect";
import {
  BuildId,
  InteractionsClient,
  clientContext,
  type DiscordClientOptions,
  type DiscordClientShape,
  type DiscordSharedServices,
  type RegisteredCommand,
  makeDiscordClient,
} from "../client/core";
import { AronaClient } from "../client/facade";
import type { SlashCommandJson } from "../commands/slash-command";
import type { ImplementedSlashCommand } from "../commands/slash-command";
import type { DiscordBot, DiscordBotOptions } from "../bot";
import { clientOptionsOf } from "../bot";
import type { DiscordInteraction } from "../model";
import type { HttpTransport } from "../transports";
import {
  createInteractionsHandler,
  type DiscordInteractionsHandlerOptions,
  type InteractionReliability,
} from "../http";
import {
  DiscordTransport,
  discordTransportCapabilities,
  type DiscordHttpCapabilities,
} from "../transport";
import { DiscordRest } from "../rest";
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
>()("@arona/platform-discord/worker/DiscordWorkerClient") {
  private static readonly makeContext = <R>(
    options: DiscordClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Effect.Effect<
    {
      readonly client: DiscordWorkerClientShape;
      readonly context: Context.Context<
        DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient
      >;
    },
    never,
    R | Scope.Scope
  > =>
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
      return {
        client,
        context: Context.add(
          clientContext(client),
          DiscordWorkerClient,
          DiscordWorkerClient.of(client),
        ),
      };
    });

  private static readonly build = <R>(
    options: DiscordClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    R
  > =>
    Layer.effectContext(
      Effect.map(DiscordWorkerClient.makeContext(options, sessions), (result) => result.context),
    );

  private static readonly transportContext = <R>(
    options: DiscordClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Effect.Effect<
    {
      readonly client: DiscordWorkerClientShape;
      readonly context: Context.Context<DiscordWorkerServices>;
    },
    never,
    DiscordTransport | R | Scope.Scope
  > =>
    Effect.gen(function* () {
      const transport = yield* DiscordTransport;
      if (transport.mode !== "http") {
        return yield* Effect.die(
          new Error("DiscordWorkerClient requires an http DiscordTransport"),
        );
      }
      const result = yield* DiscordWorkerClient.makeContext(options, sessions);
      return {
        client: result.client,
        context: Context.add(result.context, DiscordRest, transport.api),
      };
    });

  private static readonly fromTransport = <R>(
    options: DiscordClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient | DiscordRest,
    never,
    DiscordTransport | R
  > =>
    Layer.effectContext(
      Effect.map(
        DiscordWorkerClient.transportContext(options, sessions),
        (result) => result.context,
      ),
    );

  /**
   * A facade-only HTTP layer for `Discord.layer`.
   *
   * It shares the exact builder with the concrete client layer, so the facade
   * cannot drift from the client it exposes.
   */
  static readonly sharedLayerFromTransport = (
    options: DiscordClientOptions = {},
  ): Layer.Layer<DiscordSharedServices, never, DiscordTransport | MessageSessionStore> =>
    Layer.effectContext(
      Effect.map(DiscordWorkerClient.transportContext(options, MessageSessionStore), (result) =>
        clientContext(result.client),
      ),
    );

  /**
   * Builds the HTTP client from an injected `DiscordTransport`.
   *
   * The transport owns the REST client and the runtime services. The adapter
   * provides the resulting `DiscordRest` service so the interactions handler
   * can acknowledge, defer and follow up without extra wiring.
   */
  static readonly layerFromTransport = (
    options: DiscordClientOptions = {},
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient | DiscordRest,
    never,
    DiscordTransport | MessageSessionStore
  > => DiscordWorkerClient.fromTransport(options, MessageSessionStore);

  /** A transport-backed HTTP client without a session store. */
  static readonly layerFromTransportEphemeral = (
    options: DiscordClientOptions = {},
  ): Layer.Layer<
    DiscordWorkerClient | MessageRootClient | InteractionsClient | AronaClient | DiscordRest,
    never,
    DiscordTransport
  > => DiscordWorkerClient.fromTransport(options, Effect.undefined);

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

/** Services an HTTP/Worker runtime exposes. */
export type DiscordWorkerServices =
  | DiscordWorkerClient
  | MessageRootClient
  | InteractionsClient
  | AronaClient
  | DiscordRest;

/**
 * Builds the concrete HTTP/Worker client layer from a bot and a transport.
 *
 * This is the Worker-safe counterpart of the Node `program` runner. It
 * provides `DiscordRest` because the interactions handler needs it to
 * acknowledge, defer and follow up.
 */
export const layerHttp = <Commands extends readonly ImplementedSlashCommand[], R>(
  value: DiscordBot<Commands>,
  transport: HttpTransport<R>,
  options: DiscordBotOptions = {},
): Layer.Layer<DiscordWorkerServices, never, R | MessageSessionStore> => {
  const client = DiscordWorkerClient.layerFromTransport(clientOptionsOf(value, options));
  return client.pipe(Layer.provide(transport.layer));
};

/** Options for a Discord HTTP/Worker endpoint. */
export interface DiscordWorkerOptions<R, E = never> {
  readonly transport: HttpTransport<R>;
  /** A resumable store; use `MemoryStore.layer()` for a demo. */
  readonly store: Layer.Layer<MessageSessionStore, E, never>;
  /** A runtime profile such as `FetchHttpClient.layer`. */
  readonly runtime: Layer.Layer<R, never, never>;
  /** The application's Ed25519 public key, hex. */
  readonly publicKey: string;
  readonly build?: Option.Option<string> | undefined;
  readonly clientId?: string | undefined;
  readonly devGuildId?: Option.Option<string> | undefined;
  /** Extra handler options such as `defer`, `background` or `autocomplete`. */
  readonly handler?: Omit<DiscordInteractionsHandlerOptions, "client" | "publicKey"> | undefined;
  /**
   * Per-isolate dedupe, admission, and drain state. Build it once with
   * `makeInteractionReliability` and reuse it across requests; rebuilding it
   * per request forgets which interactions were already answered.
   */
  readonly reliability?: InteractionReliability | undefined;
}

/**
 * The reusable pair of callbacks for a Discord Worker deployment.
 *
 * Pass `result.layer` and `result.fetch` to `@arona/deploy-cloudflare`'s
 * `Worker` recipe, or launch the layer yourself on another HTTP runtime.
 */
export const worker = <Commands extends readonly ImplementedSlashCommand[], R, E = never>(
  value: DiscordBot<Commands>,
  options: DiscordWorkerOptions<R, E>,
): {
  readonly layer: Layer.Layer<DiscordWorkerServices, never, never>;
  readonly fetch: (request: Request) => Effect.Effect<Response, never, DiscordWorkerServices>;
} => {
  const appLayer = layerHttp(value, options.transport, {
    ...(options.build === undefined ? {} : { build: options.build }),
    ...(options.clientId === undefined ? {} : { clientId: options.clientId }),
    ...(options.devGuildId === undefined ? {} : { devGuildId: options.devGuildId }),
  }).pipe(Layer.provide(options.store), Layer.provide(options.runtime), Layer.orDie);

  const fetch = (request: Request) =>
    Effect.gen(function* () {
      const client = yield* DiscordWorkerClient;
      return yield* createInteractionsHandler({
        client,
        publicKey: options.publicKey,
        ...(options.reliability === undefined ? {} : options.reliability),
        ...options.handler,
      })(request);
    });

  return { layer: appLayer, fetch };
};

export { bot } from "../bot";
export type { DiscordBot, DiscordBotConfig, DiscordBotManifest } from "../bot";
export { gateway, http, transport } from "../transports";
export type { GatewayTransport, HttpTransport, Transport } from "../transports";

export { AronaClient } from "../client/facade";
export type { AronaClientShape } from "../client/facade";
