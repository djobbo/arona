import {
  makeCommandRegistry,
  parseInteractionId,
  type InteractionIdParts,
  type MessageSession,
  type MessageSessionStoreShape,
  type SessionStoreError,
} from "@arona/core";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "@arona/core";
import type { Component } from "@effect/ui";
import { Cause, Clock, Context, Effect, Layer, Option } from "effect";
import { mountSessionMessageWith } from "./session-render";
import type { DiscordInteraction } from "./model";
import type { DiscordMessageRoot } from "./root";
import type { DiscordWire } from "./wire";
import { jsonWire } from "./wire-json";

export type AnyComponent = Component.Members<string, any, any, any, any, any, any, any>;

/** The root capabilities the client stores and resumes. */
export interface MessageRootLike {
  readonly uuid: string;
  readonly sessionId?: string | undefined;
  readonly closed?: boolean | undefined;
  readonly sessionVersion?: number | undefined;
  interactionListener(interaction: DiscordInteraction): Effect.Effect<void, unknown>;
  readonly close: Effect.Effect<void>;
}

/** Per-component hooks the client uses when it resumes a session. */
export interface ResumableComponentOptions {
  /** Rebuilds live props from the stored props and the current interaction. */
  readonly decodeProps?: (props: unknown, interaction: DiscordInteraction) => unknown;
}

/** What the HTTP handler needs from a gateway or Worker client. */
export interface InteractionsClient {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
  handleInteraction(
    interaction: DiscordInteraction,
    options?: { readonly fresh?: boolean },
  ): Effect.Effect<void, unknown>;
  readonly releaseSessionRoots: Effect.Effect<void>;
  addRoot(root: DiscordMessageRoot): void;
  removeInteractionListener(uuid: string): void;
  registerComponent?(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): void;
}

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
  handler(interaction: DiscordInteraction, client: CommandClient): Effect.Effect<void, unknown>;
  /** The component a resumed message from this command should mount. */
  readonly session?:
    | {
        readonly key: string;
        readonly component: AnyComponent;
        readonly decodeProps?: (props: unknown, interaction: DiscordInteraction) => unknown;
      }
    | undefined;
}

export interface DiscordClientOptions {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
  readonly wire?: DiscordWire | undefined;
  /** Commands installed when the client is created. */
  readonly commands?: ReadonlyArray<RegisteredCommand> | undefined;
}

export interface DiscordClientShape extends CommandClient {
  readonly commands: ReadonlyArray<RegisteredCommand>;
  registerComponent(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): void;
  addCommand(command: RegisteredCommand): void;
  addCommands(commands: ReadonlyArray<RegisteredCommand>): void;
  removeCommand(name: string): void;
  addRoot(root: MessageRootLike): void;
  removeInteractionListener(uuid: string): void;
  readonly releaseSessionRoots: Effect.Effect<void>;
  readonly closeRoots: Effect.Effect<void>;
  handleInteraction(
    interaction: DiscordInteraction,
    options?: { readonly fresh?: boolean },
  ): Effect.Effect<void, unknown>;
}

export const isWorkerInteractionRef = (
  value: unknown,
): value is import("./types").WorkerInteractionRef =>
  typeof value === "object" && value !== null && "reply" in value;

const interactionType = (interaction: DiscordInteraction): string => {
  if (interaction.isChatInputCommand()) return "command";
  if (interaction.isButton()) return "button";
  if (interaction.isAnySelectMenu()) return "select";
  if (interaction.isModalSubmit()) return "modal";
  if (interaction.isAutocomplete()) return "autocomplete";
  return "unknown";
};

/**
 * Builds the transport-neutral Discord client core: command registry, session
 * registry, rendered-response roots and interaction routing.
 */
export const makeDiscordClient = (options: DiscordClientOptions = {}): DiscordClientShape => {
  const commands = makeCommandRegistry<RegisteredCommand>();
  const interactionRoots = new Map<string, MessageRootLike>();
  const sessionRoots = new Map<string, MessageRootLike>();
  const components = new Map<
    string,
    { readonly component: AnyComponent; readonly options: ResumableComponentOptions }
  >();
  const sessions = options.sessions;
  const build = options.build ?? "";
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

  const addRoot = (root: MessageRootLike): void => {
    interactionRoots.set(root.uuid, root);
    if (root.sessionId !== undefined) sessionRoots.set(root.sessionId, root);
  };

  const removeInteractionListener = (uuid: string): void => {
    const root = interactionRoots.get(uuid);
    interactionRoots.delete(uuid);
    if (root?.sessionId !== undefined && sessionRoots.get(root.sessionId)?.uuid === root.uuid) {
      sessionRoots.delete(root.sessionId);
    }
  };

  const releaseSessionRoots: Effect.Effect<void> = Effect.suspend(() => {
    const roots = [...sessionRoots.values()];
    sessionRoots.clear();
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: "unbounded",
    });
  });

  const closeRoots: Effect.Effect<void> = Effect.suspend(() => {
    const roots = [...interactionRoots.values()];
    interactionRoots.clear();
    sessionRoots.clear();
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: "unbounded",
    });
  });

  const registerCommandSession = (command: RegisteredCommand): void => {
    if (command.session === undefined) return;
    registerComponent(
      command.session.key,
      command.session.component,
      command.session.decodeProps === undefined ? {} : { decodeProps: command.session.decodeProps },
    );
  };

  const addCommand = (command: RegisteredCommand): void => {
    commands.add(command);
    registerCommandSession(command);
  };

  const addCommands = (next: ReadonlyArray<RegisteredCommand>): void => {
    commands.addAll(next);
    for (const command of next) registerCommandSession(command);
  };

  const resumeSession = (
    interaction: DiscordInteraction,
    session: MessageSession,
    heal: boolean,
  ): Effect.Effect<DiscordMessageRoot | undefined, unknown> =>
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
          store: sessions,
          session,
          componentKey: session.component,
          resume: message,
          skipInitial: !heal,
          ...(session.ephemeral ? { ephemeral: true } : {}),
        },
      );
      return root;
    });

  const sessionIsActive = (session: MessageSession, now: number): boolean =>
    session.status !== "closed" && (session.expiresAt === undefined || session.expiresAt > now);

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
      Effect.catchCause((cause) => Effect.sync(() => console.error(Cause.squash(cause)))),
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
      return sessionIsActive(session, now) && sessionMatchesBuild(session) ? session : undefined;
    });

  const rootForSession = (
    interaction: DiscordInteraction,
    session: MessageSession,
    stale: boolean,
    fresh: boolean,
  ): Effect.Effect<MessageRootLike | undefined, unknown> =>
    Effect.gen(function* () {
      let root = sessionRoots.get(session.id);
      if (root !== undefined && rootNeedsReplace(root, session, fresh)) {
        yield* root.close;
        root = undefined;
      }
      return root ?? (yield* resumeSession(interaction, session, stale));
    });

  const dispatchToRoot = (
    root: MessageRootLike,
    interaction: DiscordInteraction,
    stale: boolean,
  ): Effect.Effect<void, unknown> =>
    stale ? acknowledgeStale(interaction) : root.interactionListener(interaction);

  const handleSessionInteraction = (
    interaction: DiscordInteraction,
    parts: InteractionIdParts,
    fresh: boolean,
  ): Effect.Effect<boolean, unknown> =>
    Effect.gen(function* () {
      if (sessions === undefined) return false;
      const session = yield* activeSession(sessions, parts);
      if (session === undefined) return false;

      const stale = parts.version !== session.version;
      const root = yield* rootForSession(interaction, session, stale, fresh);
      if (root === undefined) return false;

      yield* dispatchToRoot(root, interaction, stale);
      return true;
    });

  const handleInteraction = (
    interaction: DiscordInteraction,
    interactionOptions: { readonly fresh?: boolean } = {},
  ): Effect.Effect<void, unknown> => {
    const type = interactionType(interaction);
    return withSpan(
      Effect.gen(function* () {
        let handled = false;

        if (interaction.isChatInputCommand()) {
          const command =
            interaction.commandName === undefined
              ? undefined
              : commands.get(interaction.commandName);
          if (command) {
            handled = true;
            yield* withSpan(
              command.handler(interaction, client).pipe(
                Effect.tap(() =>
                  count(TelemetryMetrics.commandsExecuted, 1, {
                    "messaging.system": "discord",
                    "arona.command": command.name,
                  }),
                ),
                Effect.tapError(() =>
                  count(TelemetryMetrics.commandErrors, 1, {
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

        if (!handled) {
          yield* Effect.forEach(
            [...interactionRoots.values()],
            (root) => root.interactionListener(interaction),
            { discard: true, concurrency: "unbounded" },
          );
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
    );
  };

  const client: DiscordClientShape = {
    sessions,
    build,
    wire,
    get commands() {
      return commands.list();
    },
    registerComponent,
    addCommand,
    addCommands,
    removeCommand(name) {
      commands.remove(name);
    },
    addRoot,
    removeInteractionListener,
    releaseSessionRoots,
    closeRoots,
    handleInteraction,
  };

  if (options.commands !== undefined) addCommands(options.commands);

  return client;
};

/**
 * The transport-neutral Discord client as an Effect service.
 *
 * Commands, sessions, roots and interaction routing live here; transport
 * clients compose this service with their own Layer.
 */
export class DiscordClient extends Context.Service<DiscordClient, DiscordClientShape>()(
  "@arona/discord/DiscordClient",
) {
  static readonly layer = (options: DiscordClientOptions = {}): Layer.Layer<DiscordClient> =>
    Layer.sync(DiscordClient, () => makeDiscordClient(options));
}
