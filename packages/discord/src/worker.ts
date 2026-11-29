export * from "./components";
export * from "./constants";
export * from "./http";
export * from "./modal";
export * from "./render-worker";
export * from "./rest";
export * from "./types";
export * from "./vocabulary";
export * from "./wire";
export * from "./wire-json";
export * from "./commands/command-provider";
export * from "./command-registration";

import type { MessageSession, MessageSessionStoreShape } from "@arona/core";
import { parseInteractionId, type InteractionIdParts } from "@arona/core";
import type { Component } from "@effect/ui";
import type { CreateApplicationCommandRequest } from "@distilled.cloud/discord/discord";
import type { Interaction } from "discord.js";
import { Effect, Layer, Option, Schema } from "effect";
import { CommandProvider } from "./commands/command-provider";
import type { AnyComponent, InteractionsClient, ResumableComponentOptions } from "./interactions";
import { asRestInteraction } from "./interaction-adapter";
import { mountJsonSessionMessage } from "./render-worker";
import type { DiscordMessageRoot } from "./root";
import * as Discord from "./vocabulary";
import { jsonWire } from "./wire-json";

export interface WorkerCommandSession {
  readonly key: string;
  readonly component: AnyComponent;
  readonly decodeProps?: (props: unknown, interaction: Interaction) => unknown;
}

export type WorkerCommandJson = Omit<CreateApplicationCommandRequest, "application_id">;

export interface WorkerCommand {
  readonly name: string;
  /** JSON for application-command registration. */
  readonly json?: WorkerCommandJson;
  readonly handler: (interaction: import("./http").RestInteraction) => Promise<void>;
  readonly session?: WorkerCommandSession | undefined;
}

export interface DiscordWorkerClientOptions {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
}

const isWorkerInteractionRef = (value: unknown): value is import("./types").WorkerInteractionRef =>
  typeof value === "object" &&
  value !== null &&
  "reply" in value &&
  typeof value.reply === "function";

const createCommandHost = (component: Component.Any) =>
  Discord.component({
    name: "WorkerCommandHost",
    props: Schema.Struct({
      interaction: Schema.Unknown,
      params: Schema.Unknown,
    }),
    model: Schema.Struct({}),
    message: Schema.Unknown,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
      CommandProvider(h, {
        props: { interaction: h.props.interaction },
        view: () => component(h, { props: h.props.params }),
      }),
  });

export interface WorkerCommandOptions {
  /** JSON sent to Discord when registering the command. */
  readonly command?: WorkerCommandJson;
  /** The component rendered by the command. */
  readonly component?: Component.Any;
  /** Option names copied into the component's `params` prop. */
  readonly params?: ReadonlyArray<string>;
  readonly layer?: Layer.Layer<any, any, any> | undefined;
  /** A custom handler instead of the default component mount. */
  readonly handler?: (interaction: import("./http").RestInteraction) => Promise<void>;
}

/** A command descriptor for the Worker profile, without discord.js builders. */
export const createWorkerCommand = (name: string, options: WorkerCommandOptions): WorkerCommand => {
  const Host = options.component === undefined ? undefined : createCommandHost(options.component);
  const decodeProps = (stored: unknown, current: unknown) => ({
    interaction: current,
    params: (stored as { params?: unknown } | undefined)?.params,
  });
  const session = Host === undefined ? undefined : { key: name, component: Host, decodeProps };

  const handler =
    options.handler ??
    (async (interaction) => {
      if (Host === undefined) return;
      const client = interaction.client;
      if (client.sessions === undefined) {
        throw new Error("A Worker command needs a session store");
      }
      const params = Object.fromEntries(
        (options.params ?? []).map((key) => [key, interaction.options.get(key)?.value]),
      );
      if (!isWorkerInteractionRef(interaction)) {
        throw new Error("The Worker interaction cannot be used as a message reference");
      }
      await mountJsonSessionMessage(
        interaction,
        Host,
        { interaction, params },
        {
          store: client.sessions,
          componentKey: name,
          sessionProps: { params },
          wire: jsonWire,
          ...(client.build === undefined ? {} : { build: client.build }),
          ...(options.layer === undefined ? {} : { layer: options.layer }),
        },
      );
    });

  return {
    name,
    handler,
    ...(options.command === undefined ? {} : { json: options.command }),
    ...(session === undefined ? {} : { session }),
  };
};

/**
 * A Worker/HTTP interactions runtime.
 *
 * It owns the command and session registries and resumes messages through the
 * plain-JSON wire. It does not extend or import discord.js `Client`.
 */
export class DiscordWorkerClient implements InteractionsClient {
  readonly #sessions: MessageSessionStoreShape | undefined;
  readonly #build: string | undefined;
  readonly #components = new Map<
    string,
    { readonly component: AnyComponent; readonly options: ResumableComponentOptions }
  >();
  readonly #commands = new Map<string, WorkerCommand>();
  readonly #roots = new Map<string, DiscordMessageRoot>();
  readonly #sessionRoots = new Map<string, DiscordMessageRoot>();

  constructor(options: DiscordWorkerClientOptions = {}) {
    this.#sessions = options.sessions;
    this.#build = options.build;
  }

  get sessions(): MessageSessionStoreShape | undefined {
    return this.#sessions;
  }

  get build(): string | undefined {
    return this.#build;
  }

  get commands(): ReadonlyArray<WorkerCommand> {
    return [...this.#commands.values()];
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

  addCommand(command: WorkerCommand): this {
    this.#commands.set(command.name, command);
    if (command.session !== undefined) {
      const decodeProps = command.session.decodeProps;
      this.registerComponent(
        command.session.key,
        command.session.component,
        decodeProps === undefined ? {} : { decodeProps },
      );
    }
    return this;
  }

  addCommands(commands: ReadonlyArray<WorkerCommand>): this {
    for (const command of commands) this.addCommand(command);
    return this;
  }

  removeCommand(name: string): this {
    this.#commands.delete(name);
    return this;
  }

  addRoot(root: DiscordMessageRoot): this {
    this.#roots.set(root.uuid, root);
    if (root.sessionId !== undefined) this.#sessionRoots.set(root.sessionId, root);
    return this;
  }

  removeInteractionListener(uuid: string): this {
    const root = this.#roots.get(uuid);
    this.#roots.delete(uuid);
    if (
      root?.sessionId !== undefined &&
      this.#sessionRoots.get(root.sessionId)?.uuid === root.uuid
    ) {
      this.#sessionRoots.delete(root.sessionId);
    }
    return this;
  }

  async releaseSessionRoots(): Promise<void> {
    const roots = [...this.#sessionRoots.values()];
    await Promise.all(roots.map((root) => root.unmount()));
    this.#sessionRoots.clear();
  }

  async handleInteraction(
    interaction: Interaction,
    options: { readonly fresh?: boolean } = {},
  ): Promise<void> {
    if (interaction.isChatInputCommand()) {
      const command = this.#commands.get(interaction.commandName);
      if (command) {
        await command.handler(asRestInteraction(interaction));
        return;
      }
    }

    const parts = "customId" in interaction ? parseInteractionId(interaction.customId) : undefined;
    if (parts !== undefined && this.#sessions !== undefined) {
      if (await this.#handleSession(interaction, parts, options.fresh === true)) return;
    }

    const roots = [...this.#roots.values()];
    await Promise.all(roots.map((root) => root.interactionListener(interaction)));
  }

  async #handleSession(
    interaction: Interaction,
    parts: InteractionIdParts,
    fresh: boolean,
  ): Promise<boolean> {
    const store = this.#sessions;
    if (store === undefined) return false;
    const found = await Effect.runPromise(store.get(parts.sessionId));
    if (Option.isNone(found)) return false;
    const session = found.value;
    if (
      session.status === "closed" ||
      (session.expiresAt !== undefined && session.expiresAt <= Date.now())
    ) {
      return false;
    }
    if (
      session.build !== "" &&
      this.#build !== undefined &&
      this.#build !== "" &&
      session.build !== this.#build
    ) {
      return false;
    }

    let root = this.#sessionRoots.get(session.id);
    if (root !== undefined && (fresh || root.closed || root.sessionVersion !== session.version)) {
      await root.unmount();
      root = undefined;
    }

    const stale = parts.version !== session.version;
    if (root === undefined) {
      root = await this.#resumeSession(interaction, session, stale);
      if (root === undefined) return false;
    }

    if (stale) {
      if (
        interaction.isRepliable() &&
        !interaction.replied &&
        !interaction.deferred &&
        "deferUpdate" in interaction
      ) {
        await interaction.deferUpdate().catch((error: unknown) => console.error(error));
      }
      return true;
    }

    await root.interactionListener(interaction);
    return true;
  }

  async #resumeSession(
    interaction: Interaction,
    session: MessageSession,
    heal: boolean,
  ): Promise<DiscordMessageRoot | undefined> {
    const store = this.#sessions;
    if (store === undefined) return undefined;
    const registered = this.#components.get(session.component);
    if (registered === undefined) return undefined;
    if (!("reply" in interaction) || typeof interaction.reply !== "function") return undefined;
    const message = "message" in interaction ? (interaction.message ?? undefined) : undefined;
    if (message === undefined) return undefined;
    const props = registered.options.decodeProps?.(session.props, interaction) ?? session.props;

    const { root } = await mountJsonSessionMessage(interaction, registered.component, props, {
      store,
      session,
      componentKey: session.component,
      resume: message,
      skipInitial: !heal,
      ...(this.#build === undefined ? {} : { build: this.#build }),
      ...(session.ephemeral ? { ephemeral: true } : {}),
      wire: jsonWire,
    });
    return root;
  }
}
