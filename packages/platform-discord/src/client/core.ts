import {
  isActive,
  MessageRootClient,
  MessageSessionStore,
  parseInteractionId,
  type AnyComponent,
  type InteractionIdParts,
  type MessageRootClientShape,
  type MessageSession,
  type MessageSessionStoreShape,
  type SessionStoreError,
} from "@arona/core";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "@arona/core";
import { Clock, Context, Effect, Option, Predicate, type Layer } from "effect";
import { AronaClient, type AronaClientShape } from "./facade";
import { DiscordInteractionKind, discordInteractionKind, type DiscordInteraction } from "../model";
import { mountSessionMessageWith } from "../render/session";
import type { DiscordMessageRoot } from "../host/root";
import type { DiscordWire } from "../wire";
import { jsonWire } from "../wire/json";
import type { WorkerInteractionRef } from "../types";

export type { AnyComponent } from "@arona/core";

/**
 * Closing roots can trigger platform edits or deletes. Bound the fan-out so a
 * shutdown cannot open one request per root at once.
 */
const CLOSE_CONCURRENCY = 8;

/** The root capabilities the client stores and resumes. */
export interface InteractionIndexHost {
  interactionIds(): ReadonlyArray<string>;
  setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void;
}

export interface MessageRootLike {
  readonly uuid: string;
  readonly sessionId?: string | undefined;
  readonly closed?: boolean | undefined;
  readonly sessionVersion?: number | undefined;
  readonly host?: InteractionIndexHost | undefined;
  interactionListener(interaction: DiscordInteraction): Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

/** Per-component hooks the client uses when it resumes a session. */
export interface ResumableComponentOptions {
  /** Rebuilds live props from the stored props and the current interaction. */
  readonly decodeProps?: (props: unknown, interaction: DiscordInteraction) => unknown;
  /** Provided again when a restarted process resumes the component. */
  readonly layer?: Layer.Layer<any, never, never> | undefined;
}

/** What the HTTP handler needs from a gateway or Worker client. */
export interface InteractionsClientShape {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
  handleInteraction(
    interaction: DiscordInteraction,
    options?: { readonly fresh?: boolean },
  ): Effect.Effect<void>;
  readonly closeRoots: Effect.Effect<void>;
  /** Optional for test doubles; defaults to `closeRoots`. */
  readonly closeResponseRoots?: Effect.Effect<void> | undefined;
  addRoot(root: DiscordMessageRoot): void;
  removeInteractionListener(uuid: string): void;
  registerComponent?(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): void;
}

/** The client service consumed by the HTTP interactions handler. */
export class InteractionsClient extends Context.Service<
  InteractionsClient,
  InteractionsClientShape
>()("@arona/platform-discord/client/InteractionsClient") {}

/** The services every Discord transport exposes through the facade. */
export type DiscordSharedServices = AronaClient | MessageRootClient | InteractionsClient;

/** The concrete shape every Discord client builder assembles. */
export type DiscordClientFacade = AronaClientShape & DiscordClientShape;

/**
 * The context fragment every Discord client shares.
 *
 * Gateway and Worker clients differ in their inbound transport and wire, not
 * in the facade. Building this once keeps the concrete class optional and stops
 * callers from re-projecting a full client context by hand.
 */
export const clientContext = <Shape extends DiscordClientFacade>(
  client: Shape,
): Context.Context<DiscordSharedServices> =>
  Context.add(
    Context.add(Context.make(InteractionsClient, client), MessageRootClient, client),
    AronaClient,
    client,
  );

/** The client capabilities a command handler can rely on. */
export interface CommandClient {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build: string;
  readonly wire: DiscordWire;
  registerComponent(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): void;
}

/** A command registered with a transport-neutral client core. */
export interface RegisteredCommand<Json = unknown> {
  readonly name: string;
  /** Registration JSON for Discord. */
  readonly json?: Json;
  handler(interaction: DiscordInteraction, client: CommandClient): Effect.Effect<void>;
  /** The component a resumed message from this command should mount. */
  readonly session?:
    | {
        readonly key: string;
        readonly component: AnyComponent;
        readonly decodeProps?: (props: unknown, interaction: DiscordInteraction) => unknown;
        /** Provided again when a restarted process resumes the component. */
        readonly layer?: Layer.Layer<any, never, never> | undefined;
      }
    | undefined;
}

export interface DiscordClientOptions {
  /** Pass `Config.option(...)` directly. Defaults to the `BuildId` reference. */
  readonly build?: Option.Option<string> | undefined;
  /** Commands installed when the client is created. */
  readonly commands?: ReadonlyArray<RegisteredCommand> | undefined;
}

export { BuildId } from "../build";

/** The Discord application identity shared by clients and command registration. */
export const DiscordApplication = Context.Reference<{
  readonly clientId?: string | undefined;
  readonly devGuildId?: Option.Option<string> | undefined;
}>("@arona/platform-discord/client/DiscordApplication", {
  defaultValue: () => ({}),
});

/** The transport-neutral Discord client surface. */
export interface DiscordClientShape extends CommandClient {
  readonly commands: ReadonlyArray<RegisteredCommand>;
  registerComponent(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): void;
  addRoot(root: MessageRootLike): void;
  removeInteractionListener(uuid: string): void;
  readonly closeRoots: Effect.Effect<void>;
  readonly closeResponseRoots: Effect.Effect<void>;
  handleInteraction(
    interaction: DiscordInteraction,
    options?: { readonly fresh?: boolean },
  ): Effect.Effect<void>;
}

const isWorkerInteractionRef = (value: unknown): value is WorkerInteractionRef =>
  Predicate.isObject(value) && "reply" in value;

const interactionType = (interaction: DiscordInteraction): string =>
  DiscordInteractionKind.$match(discordInteractionKind(interaction), {
    Command: () => "command",
    Button: () => "button",
    Select: () => "select",
    Modal: () => "modal",
    Autocomplete: () => "autocomplete",
    Unknown: () => "unknown",
  });

/**
 * Builds the transport-neutral Discord client core: command list, session
 * registry, rendered-response roots and interaction routing.
 *
 * `sessions` comes from the client layer's context; passing one enables
 * resumable messages.
 */
export const makeDiscordClient = (
  options: DiscordClientOptions & { readonly wire?: DiscordWire | undefined } = {
    build: Option.none(),
  },
  sessions?: MessageSessionStoreShape,
): DiscordClientShape => {
  const commands = options.commands ?? [];
  const commandsByName = new Map(commands.map((command) => [command.name, command]));
  const interactionRoots = new Map<string, MessageRootLike>();
  const sessionRoots = new Map<string, MessageRootLike>();
  const byCustomId = new Map<string, MessageRootLike>();
  const idsByRoot = new Map<string, ReadonlyArray<string>>();
  const components = new Map<
    string,
    { readonly component: AnyComponent; readonly options: ResumableComponentOptions }
  >();
  const build = Option.getOrUndefined(options.build ?? Option.none()) ?? "";
  const wire = options.wire ?? jsonWire;

  const registerComponent = (
    key: string,
    component: AnyComponent,
    componentOptions: ResumableComponentOptions = {},
  ): void => {
    const existing = components.get(key);
    components.set(key, {
      component,
      options: { ...existing?.options, ...componentOptions },
    });
  };

  const reindex = (root: MessageRootLike, ids: ReadonlyArray<string>): void => {
    for (const id of idsByRoot.get(root.uuid) ?? []) {
      if (byCustomId.get(id)?.uuid === root.uuid) byCustomId.delete(id);
    }
    idsByRoot.set(root.uuid, ids);
    for (const id of ids) byCustomId.set(id, root);
  };

  const unindex = (root: MessageRootLike): void => {
    reindex(root, []);
    idsByRoot.delete(root.uuid);
  };

  const addRoot = (root: MessageRootLike): void => {
    interactionRoots.set(root.uuid, root);
    if (root.sessionId !== undefined) sessionRoots.set(root.sessionId, root);
    root.host?.setInteractionIndex((ids) => {
      // A removed root can still commit; its listener must not resurrect it.
      if (interactionRoots.has(root.uuid)) reindex(root, ids);
    });
  };

  const removeInteractionListener = (uuid: string): void => {
    const root = interactionRoots.get(uuid);
    interactionRoots.delete(uuid);
    if (root !== undefined) unindex(root);
    if (root?.sessionId !== undefined && sessionRoots.get(root.sessionId)?.uuid === root.uuid) {
      sessionRoots.delete(root.sessionId);
    }
  };

  const rootClient: MessageRootClientShape = {
    addRoot,
    removeInteractionListener,
    registerComponent,
  };

  const closeRoots: Effect.Effect<void> = Effect.suspend(() => {
    const roots = [...interactionRoots.values()];
    for (const root of roots) unindex(root);
    interactionRoots.clear();
    sessionRoots.clear();
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: CLOSE_CONCURRENCY,
    });
  });

  /**
   * Closes roots that belong to one HTTP response.
   *
   * Session roots are owned by the store and outlive the interaction; closing
   * them here tore down every other in-flight interaction.
   */
  const closeResponseRoots: Effect.Effect<void> = Effect.suspend(() => {
    const roots = [...interactionRoots.values()].filter((root) => root.sessionId === undefined);
    for (const root of roots) {
      interactionRoots.delete(root.uuid);
      unindex(root);
    }
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: CLOSE_CONCURRENCY,
    });
  });

  for (const command of commands) {
    if (command.session === undefined) continue;
    registerComponent(command.session.key, command.session.component, {
      ...(command.session.decodeProps === undefined
        ? {}
        : { decodeProps: command.session.decodeProps }),
      ...(command.session.layer === undefined ? {} : { layer: command.session.layer }),
    });
  }

  const resumeSession = (interaction: DiscordInteraction, session: MessageSession, heal: boolean) =>
    Effect.gen(function* () {
      if (sessions === undefined) return undefined;

      const registered = components.get(session.component);
      if (registered === undefined) return undefined;

      const message = interaction.message;
      if (message === undefined) return undefined;

      const props = registered.options.decodeProps?.(session.props, interaction) ?? session.props;
      if (!isWorkerInteractionRef(interaction)) return undefined;

      const { root } = yield* mountSessionMessageWith(
        wire,
        interaction,
        registered.component,
        props,
        {
          session,
          componentKey: session.component,
          resume: message,
          skipInitial: !heal,
          ...(session.ephemeral ? { ephemeral: true } : {}),
          ...(registered.options.layer === undefined ? {} : { layer: registered.options.layer }),
        },
      ).pipe(Effect.provideService(MessageSessionStore, sessions));
      return root;
    });

  const sessionMatchesBuild = (session: MessageSession): boolean =>
    session.build === "" || build === "" || session.build === build;

  const rootNeedsReplace = (
    root: MessageRootLike,
    session: MessageSession,
    fresh: boolean,
  ): boolean => fresh || root.closed || root.sessionVersion !== session.version;

  const acknowledgeStale = (interaction: DiscordInteraction): Effect.Effect<void> => {
    if (!interaction.isRepliable() || interaction.replied || interaction.deferred) {
      return Effect.void;
    }
    return interaction.deferUpdate.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Discord stale interaction acknowledgment failed", cause),
      ),
    );
  };

  const activeSession = (
    store: MessageSessionStoreShape,
    parts: InteractionIdParts,
  ): Effect.Effect<MessageSession | undefined, SessionStoreError> =>
    Effect.gen(function* () {
      const found = yield* store.get(parts.sessionId);
      if (Option.isNone(found)) return undefined;
      const now = yield* Clock.currentTimeMillis;
      const session = found.value;
      return isActive(session, now) && sessionMatchesBuild(session) ? session : undefined;
    });

  /**
   * A session belongs to the platform message it was mounted on.
   *
   * The interaction id is only a routing key: it is visible in the message
   * components and can be replayed from a different message or guild. Before
   * resuming a session, the stored message reference must match the message
   * the interaction arrived on. Missing references stay permissive for records
   * written before a message was attached.
   */
  const sessionOwnsInteraction = (
    session: MessageSession,
    interaction: DiscordInteraction,
  ): boolean => {
    const stored = session.message;
    if (stored === undefined) return true;
    const incoming = interaction.message;
    if (incoming === undefined) return false;
    if (incoming.id !== stored.id) return false;
    if (
      stored.channelId !== undefined &&
      interaction.channelId !== undefined &&
      interaction.channelId !== stored.channelId
    ) {
      return false;
    }
    if (
      stored.guildId !== undefined &&
      interaction.guildId !== undefined &&
      interaction.guildId !== stored.guildId
    ) {
      return false;
    }
    return true;
  };

  /** Whether this exact platform interaction already committed to the session. */
  const isDuplicateInteraction = (
    session: MessageSession,
    interaction: DiscordInteraction,
  ): boolean =>
    typeof interaction.id === "string" &&
    interaction.id.length > 0 &&
    session.lastInteractionId === interaction.id;

  const rootForSession = (
    interaction: DiscordInteraction,
    session: MessageSession,
    stale: boolean,
    fresh: boolean,
  ) =>
    Effect.gen(function* () {
      let root = sessionRoots.get(session.id);
      if (root !== undefined && rootNeedsReplace(root, session, fresh)) {
        yield* root.close;
        root = undefined;
      }
      return root ?? (yield* resumeSession(interaction, session, stale));
    });

  const dispatchToRoot = (root: MessageRootLike, interaction: DiscordInteraction, stale: boolean) =>
    stale ? acknowledgeStale(interaction) : root.interactionListener(interaction);

  const handleSessionInteraction = (
    interaction: DiscordInteraction,
    parts: InteractionIdParts,
    fresh: boolean,
  ) =>
    Effect.gen(function* () {
      if (sessions === undefined) return false;
      const session = yield* activeSession(sessions, parts);
      if (session === undefined) return false;

      // A duplicate delivery and a component replayed onto another message are
      // both refused before a root is resumed. Acknowledge them so Discord does
      // not show the press as failed, and do not fall through to the global
      // custom-id index: that would reach the same session by another route.
      //
      // This is the cheap refusal for a session this process can already see.
      // The authoritative duplicate check runs inside the session lease
      // (`mountSessionMessage` commits `lastInteractionId` under compare-and-set
      // and re-checks it there), so a cold process and two racing workers reach
      // the same answer. A refusal here is a normal interaction result, so the
      // HTTP reliability ledger still captures and replays it.
      if (isDuplicateInteraction(session, interaction)) {
        yield* acknowledgeStale(interaction);
        return true;
      }
      if (!sessionOwnsInteraction(session, interaction)) {
        yield* acknowledgeStale(interaction);
        return true;
      }

      const stale = parts.version !== session.version;
      const root = yield* rootForSession(interaction, session, stale, fresh);
      if (root === undefined) return false;

      yield* dispatchToRoot(root, interaction, stale);
      return true;
    });

  const handleInteraction = (
    interaction: DiscordInteraction,
    interactionOptions: { readonly fresh?: boolean } = {},
  ): Effect.Effect<void> => {
    const type = interactionType(interaction);
    return withSpan(
      Effect.gen(function* () {
        let handled = false;

        if (DiscordInteractionKind.$is("Command")(discordInteractionKind(interaction))) {
          const command =
            interaction.commandName === undefined
              ? undefined
              : commandsByName.get(interaction.commandName);
          if (command) {
            handled = true;
            yield* withSpan(
              command.handler(interaction, client).pipe(
                Effect.tapError(() =>
                  count(TelemetryMetrics.commandErrors, 1, {
                    "messaging.system": "discord",
                    "arona.command": command.name,
                  }),
                ),
                Effect.catchCause((cause) =>
                  Effect.logError("Discord command handler failed", cause),
                ),
                Effect.tap(() =>
                  count(TelemetryMetrics.commandsExecuted, 1, {
                    "messaging.system": "discord",
                    "arona.command": command.name,
                  }),
                ),
              ),
              TelemetrySpans.command,
              {
                attributes: {
                  "messaging.system": "discord",
                  "arona.command": command.name,
                },
              },
            );
          }
        }

        const parts =
          interaction.customId === undefined ? undefined : parseInteractionId(interaction.customId);
        if (!handled && parts !== undefined && sessions !== undefined) {
          handled = yield* handleSessionInteraction(
            interaction,
            parts,
            interactionOptions.fresh === true,
          );
        }

        if (!handled && interaction.customId !== undefined) {
          const indexed = byCustomId.get(interaction.customId);
          if (indexed !== undefined) {
            yield* indexed.interactionListener(interaction);
            handled = true;
          }
        }

        yield* count(TelemetryMetrics.interactions, 1, {
          "messaging.system": "discord",
          "arona.interaction.type": type,
          "arona.handled": handled,
        });
      }),
      TelemetrySpans.interaction,
      {
        kind: "consumer",
        attributes: {
          "messaging.system": "discord",
          "arona.interaction.type": type,
        },
      },
    ).pipe(
      Effect.provideService(MessageRootClient, rootClient),
      Effect.catchCause((cause) => Effect.logError("Discord interaction handling failed", cause)),
    );
  };

  const client: DiscordClientShape = {
    sessions,
    build,
    wire,
    commands,
    registerComponent,
    addRoot,
    removeInteractionListener,
    closeRoots,
    closeResponseRoots,
    handleInteraction,
  };

  return client;
};
