import {
  CommandRegistry,
  parseInteractionId,
  type InteractionIdParts,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "@arona/core";
import type { Component } from "@effect/ui";
import { Cause, Clock, Effect, Option } from "effect";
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
  addRoot(root: DiscordMessageRoot): InteractionsClient;
  removeInteractionListener(uuid: string): InteractionsClient;
  registerComponent?(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): InteractionsClient;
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
  ): unknown;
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

export interface DiscordClientCoreOptions {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
  readonly wire?: DiscordWire | undefined;
  /** Commands installed when the client is created. */
  readonly commands?: ReadonlyArray<RegisteredCommand> | undefined;
}

export const isWorkerInteractionRef = (
  value: unknown,
): value is import("./types").WorkerInteractionRef =>
  typeof value === "object" &&
  value !== null &&
  "reply" in value;

/**
 * The transport-neutral Discord client core: command registry, session
 * registry, rendered-response roots and interaction routing.
 */
export class DiscordClientCore implements InteractionsClient {
  readonly #commands = new CommandRegistry<RegisteredCommand>();
  readonly #interactionRoots = new Map<string, MessageRootLike>();
  readonly #sessionRoots = new Map<string, MessageRootLike>();
  readonly #components = new Map<
    string,
    { readonly component: AnyComponent; readonly options: ResumableComponentOptions }
  >();
  readonly #sessions: MessageSessionStoreShape | undefined;
  readonly #build: string;
  readonly #wire: DiscordWire;

  constructor(options: DiscordClientCoreOptions = {}) {
    this.#sessions = options.sessions;
    this.#build = options.build ?? "";
    this.#wire = options.wire ?? jsonWire;
    if (options.commands !== undefined) this.addCommands(options.commands);
  }

  /** The session store this client resumes from, if one was provided. */
  get sessions(): MessageSessionStoreShape | undefined {
    return this.#sessions;
  }

  /** The application build fingerprint checked against stored sessions. */
  get build(): string {
    return this.#build;
  }

  get wire(): DiscordWire {
    return this.#wire;
  }

  get commands(): ReadonlyArray<RegisteredCommand> {
    return this.#commands.list();
  }

  registerComponent(
    key: string,
    component: AnyComponent,
    options: ResumableComponentOptions = {},
  ): this {
    const existing = this.#components.get(key);
    this.#components.set(key, {
      component,
      options: { ...existing?.options, ...options },
    });
    return this;
  }

  addCommand(command: RegisteredCommand): this {
    this.#commands.add(command);
    this.#registerCommandSession(command);
    return this;
  }

  addCommands(commands: ReadonlyArray<RegisteredCommand>): this {
    this.#commands.addAll(commands);
    for (const command of commands) this.#registerCommandSession(command);
    return this;
  }

  removeCommand(name: string): this {
    this.#commands.remove(name);
    return this;
  }

  addRoot(root: MessageRootLike): this {
    this.#interactionRoots.set(root.uuid, root);
    if (root.sessionId !== undefined) this.#sessionRoots.set(root.sessionId, root);
    return this;
  }

  removeInteractionListener(uuid: string): this {
    const root = this.#interactionRoots.get(uuid);
    this.#interactionRoots.delete(uuid);
    if (
      root?.sessionId !== undefined &&
      this.#sessionRoots.get(root.sessionId)?.uuid === root.uuid
    ) {
      this.#sessionRoots.delete(root.sessionId);
    }
    return this;
  }

  get releaseSessionRoots(): Effect.Effect<void> {
    const roots = [...this.#sessionRoots.values()];
    this.#sessionRoots.clear();
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: "unbounded",
    });
  }

  get closeRoots(): Effect.Effect<void> {
    const roots = [...this.#interactionRoots.values()];
    this.#interactionRoots.clear();
    this.#sessionRoots.clear();
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: "unbounded",
    });
  }

  /**
   * Handles one interaction, including commands, warm roots and cold session
   * resumes.
   *
   * `fresh` discards a warm session root first. HTTP adapters use it because
   * every interaction has its own response buffer and interaction token.
   */
  handleInteraction(
    interaction: DiscordInteraction,
    options: { readonly fresh?: boolean } = {},
  ): Effect.Effect<void, unknown> {
    const type = interactionType(interaction);
    return withSpan(
      Effect.gen({ self: this }, function* () {
        let handled = false;

        if (interaction.isChatInputCommand()) {
          const command =
            interaction.commandName === undefined
              ? undefined
              : this.#commands.get(interaction.commandName);
          if (command) {
            handled = true;
            yield* withSpan(
              command.handler(interaction, this).pipe(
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
        if (!handled && parts !== undefined && this.#sessions !== undefined) {
          handled = yield* this.#handleSessionInteraction(
            interaction,
            parts,
            options.fresh === true,
          );
        }

        if (!handled) {
          yield* Effect.forEach(
            [...this.#interactionRoots.values()],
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
  }

  #handleSessionInteraction(
    interaction: DiscordInteraction,
    parts: InteractionIdParts,
    fresh: boolean,
  ): Effect.Effect<boolean, unknown> {
    return Effect.gen({ self: this }, function* () {
      const store = this.#sessions;
      if (store === undefined) return false;

      const found = yield* store.get(parts.sessionId);
      if (Option.isNone(found)) return false;

      const session = found.value;
      const now = yield* Clock.currentTimeMillis;
      if (
        session.status === "closed" ||
        (session.expiresAt !== undefined && session.expiresAt <= now)
      ) {
        return false;
      }
      if (session.build !== "" && this.#build !== "" && session.build !== this.#build) {
        return false;
      }

      let root = this.#sessionRoots.get(session.id);
      if (root !== undefined && (fresh || root.closed || root.sessionVersion !== session.version)) {
        yield* root.close;
        root = undefined;
      }

      const stale = parts.version !== session.version;
      if (root === undefined) {
        root = yield* this.#resumeSession(interaction, session, stale);
        if (root === undefined) return false;
      }

      if (stale) {
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          yield* interaction.deferUpdate.pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => console.error(Cause.squash(cause))),
            ),
          );
        }
        return true;
      }

      yield* root.interactionListener(interaction);
      return true;
    });
  }

  #resumeSession(
    interaction: DiscordInteraction,
    session: MessageSession,
    heal: boolean,
  ): Effect.Effect<DiscordMessageRoot | undefined, unknown> {
    return Effect.gen({ self: this }, function* () {
      const store = this.#sessions;
      if (store === undefined) return undefined;

      const registered = this.#components.get(session.component);
      if (registered === undefined) return undefined;

      const message = interaction.message;
      if (message === undefined) return undefined;

      const props = registered.options.decodeProps?.(session.props, interaction) ?? session.props;
      if (!isWorkerInteractionRef(interaction)) return undefined;

      const { root } = yield* mountSessionMessageWith(
        this.#wire,
        interaction,
        registered.component,
        props,
        {
          store,
          session,
          componentKey: session.component,
          resume: message,
          skipInitial: !heal,
          ...(session.ephemeral ? { ephemeral: true } : {}),
        },
      );
      return root;
    });
  }

  #registerCommandSession(command: RegisteredCommand): void {
    if (command.session === undefined) return;
    this.registerComponent(
      command.session.key,
      command.session.component,
      command.session.decodeProps === undefined ? {} : { decodeProps: command.session.decodeProps },
    );
  }
}

const interactionType = (interaction: DiscordInteraction): string => {
  if (interaction.isChatInputCommand()) return "command";
  if (interaction.isButton()) return "button";
  if (interaction.isAnySelectMenu()) return "select";
  if (interaction.isModalSubmit()) return "modal";
  if (interaction.isAutocomplete()) return "autocomplete";
  return "unknown";
};
