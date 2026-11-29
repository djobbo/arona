import {
  makeSessionId,
  mountBotMessage,
  SessionConflict,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { type Component, type Renderer, type View } from "@effect/ui";
import { Effect, Exit, Option, type Layer as LayerType } from "effect";
import { SecureRandom } from "effect/crypto";
import { create as createHost, type DiscordHost, layerFor as hostLayerFor } from "./host";
import type { DiscordMessageRoot } from "./root";
import { DiscordMessageTarget, MessageTarget } from "./target";
import type { InteractionRef, MessageRenderOptions } from "./types";
import type { DiscordWire } from "./wire";

/** A component whose shape the session mount accepts. */
export type SessionComponent<
  Name extends string = string,
  Props = any,
  Model = any,
  Msg = any,
  Events = any,
  R = any,
  V extends View.Elements = View.Elements,
> = Component.Members<Name, Props, Model, Msg, Events, R, V, any>;

interface RootClient {
  addRoot(root: DiscordMessageRoot): unknown;
  removeInteractionListener(uuid: string): unknown;
  registerComponent?(key: string, component: SessionComponent): unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isRootClient = (value: unknown): value is RootClient =>
  isRecord(value) &&
  typeof value["addRoot"] === "function" &&
  typeof value["removeInteractionListener"] === "function";

const clientOf = (ref: InteractionRef): RootClient | undefined => {
  if (!isRecord(ref)) return undefined;
  const client = ref["client"];
  return isRootClient(client) ? client : undefined;
};

/** Options for a message whose state is persisted between processes. */
/** Rendering options shared by the gateway and Worker profiles. */
export interface MountWireOptions extends MessageRenderOptions {
  readonly layer?: LayerType.Layer<any, any, any> | undefined;
  /** Models from `Root.snapshot` to resume from. */
  readonly state?: Renderer.State | undefined;
  /** Serializer/modal adapter. */
  readonly wire?: DiscordWire | undefined;
}

/**
 * Mounts a component with a specific wire. This is the only implementation of
 * the non-session mount lifecycle; the gateway and Worker entry points just
 * choose a wire and re-export it.
 */
export const mountMessageWith = async <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  wire: DiscordWire,
  ref: InteractionRef,
  component: SessionComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountWireOptions = {},
): Promise<{ message: import("discord.js").Message; root: DiscordMessageRoot }> => {
  const target = new DiscordMessageTarget(ref, options);
  const host = createHost(target, {
    wire,
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
  });
  const layer: [LayerType.Layer<any, any, any>, ...Array<LayerType.Layer<any, any, any>>] = [
    MessageTarget.fromTarget(target),
    hostLayerFor(host),
    ...(options.layer === undefined ? [] : [options.layer]),
  ];

  return mountBotMessage<
    DiscordHost,
    import("discord.js").Message,
    import("./types").MessageSnapshot,
    import("discord.js").Interaction,
    Props
  >({
    component,
    props,
    host,
    target,
    container: host.container,
    layer,
    onInteraction: async (interaction) => {
      await host.dispatchInteraction(interaction);
    },
    client: clientOf(ref),
    ref,
    renderOptions: options,
    ...(options.state === undefined ? {} : { state: options.state }),
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
  });
};

export interface SessionMountOptions extends MessageRenderOptions {
  readonly layer?: LayerType.Layer<any, any, any> | undefined;
  /** Models from `Root.snapshot` to resume from. */
  readonly state?: Renderer.State | undefined;
  /** Serializer/modal adapter. Defaults to the profile's wire. */
  readonly wire?: DiscordWire | undefined;
  readonly store: MessageSessionStoreShape;
  /** Key the client uses to resolve the component again after a restart. */
  readonly componentKey: string;
  /** Resume an existing record. Without it a new record is created. */
  readonly session?: MessageSession | undefined;
  /** Props to persist; defaults to the live `props` argument. */
  readonly sessionProps?: unknown;
  /** Application build fingerprint. Empty means "do not check". */
  readonly build?: string;
  readonly id?: string;
  readonly ttl?: number;
  /** How long an interaction lease is held. Defaults to 10 seconds. */
  readonly leaseTtlMs?: number;
}

export interface SessionMountResult {
  readonly message: import("discord.js").Message;
  readonly root: DiscordMessageRoot;
  readonly session: MessageSession;
}

/**
 * Shared implementation of `mountSessionMessage` for both Discord wires.
 *
 * The only difference between the gateway and Worker profiles is how a tree
 * becomes a payload (`DiscordWire`), so the session protocol, interaction
 * serialization, lease renewal and conflict healing live here once.
 */
export const mountSessionMessageWith = async <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  wire: DiscordWire,
  ref: InteractionRef,
  component: SessionComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: SessionMountOptions,
): Promise<SessionMountResult> => {
  const store = options.store;
  let session = options.session;
  if (session === undefined) {
    const now = Date.now();
    session = {
      id: options.id ?? makeSessionId(),
      version: 0,
      status: "pending",
      component: options.componentKey,
      build: options.build ?? "",
      props: options.sessionProps ?? props,
      state: undefined,
      ephemeral: options.ephemeral ?? false,
      createdAt: now,
      updatedAt: now,
      ...(options.ttl === undefined ? {} : { expiresAt: now + options.ttl }),
    };
    await Effect.runPromise(store.create(session));
  }

  const target = new DiscordMessageTarget(ref, options);
  const host = createHost(target, {
    wire,
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
  });
  host.setSession({ id: session.id, version: session.version });

  const layer: [LayerType.Layer<any, any, any>, ...Array<LayerType.Layer<any, any, any>>] = [
    MessageTarget.fromTarget(target),
    hostLayerFor(host),
    ...(options.layer === undefined ? [] : [options.layer]),
  ];

  const client = clientOf(ref);
  client?.registerComponent?.(options.componentKey, component);

  let current = session;
  // Interactions on one root are serialized: a second click must not snapshot
  // state before the first one has been stored.
  let pending: Promise<void> = Promise.resolve();

  const { message, root } = await mountBotMessage<
    DiscordHost,
    import("discord.js").Message,
    import("./types").MessageSnapshot,
    import("discord.js").Interaction,
    Props
  >({
    component,
    props,
    host,
    target,
    container: host.container,
    layer,
    onInteraction: (interaction, mounted) => {
      const run = pending.then(async () => {
        const sessionId = current.id;
        const owner = SecureRandom.uuidV4Unsafe();
        const leaseTtlMs = options.leaseTtlMs ?? 10_000;
        const acquired = await Effect.runPromise(store.acquire(sessionId, owner, leaseTtlMs));
        if (!acquired) {
          throw new Error(`Message session ${sessionId} is busy; retry the interaction`);
        }

        let leaseLost = false;
        const renewal = setInterval(
          () => {
            void Effect.runPromise(store.renew(sessionId, owner, leaseTtlMs))
              .then((renewed) => {
                if (!renewed) leaseLost = true;
              })
              .catch(() => {
                leaseLost = true;
              });
          },
          Math.max(100, Math.floor(leaseTtlMs / 2)),
        );

        try {
          // Another process may have committed while we were not holding the
          // lease. The lease makes this read stable for our write.
          const latest = await Effect.runPromise(store.get(sessionId));
          if (Option.isSome(latest)) current = latest.value;

          const before = host.commits;
          host.setSessionVersion(current.version + 1);
          const handled = await host.dispatchInteraction(interaction);
          if (!handled || host.commits === before) {
            host.setSessionVersion(current.version);
            return;
          }
          if (leaseLost) {
            host.setSessionVersion(current.version);
            return;
          }

          const state = await Effect.runPromise(mounted.snapshot);
          if (leaseLost) {
            host.setSessionVersion(current.version);
            return;
          }

          current = await Effect.runPromise(
            store.update(sessionId, current.version, (stored) => ({
              ...stored,
              status: "active",
              state,
            })),
          );
          mounted.setSessionVersion(current.version);
          host.setSessionVersion(current.version);
        } catch (error) {
          // The message already shows the optimistic version. Re-point the
          // host at the stored version so the next interaction heals instead
          // of colliding with a version that was never committed.
          if (error instanceof SessionConflict) {
            const latest = await Effect.runPromise(store.get(sessionId));
            if (Option.isSome(latest)) {
              current = latest.value;
              host.setSessionVersion(current.version);
              mounted.setSessionVersion(current.version);
            }
          }
          throw error;
        } finally {
          clearInterval(renewal);
          await Effect.runPromise(store.release(sessionId, owner)).catch((error) =>
            console.error(error),
          );
        }
      });
      pending = run.catch(() => {});
      return run;
    },
    client,
    ref,
    renderOptions: options,
    ...(session.state === undefined ? {} : { state: session.state }),
    session: { id: session.id, version: session.version },
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
  });

  // A very fast interaction can race these two writes. The store is the
  // source of truth, so on a conflict keep the record the interaction stored.
  const refresh = async (fallback: MessageSession): Promise<MessageSession> => {
    const latest = await Effect.runPromise(store.get(fallback.id));
    return Option.isSome(latest) ? latest.value : fallback;
  };

  if (message.id !== "" && current.message?.id !== message.id) {
    const channelId = (message as { channelId?: string }).channelId;
    const guildId = (message as { guildId?: string }).guildId;
    const attached = await Effect.runPromiseExit(
      store.attachMessage(current.id, {
        id: message.id,
        ...(channelId === undefined ? {} : { channelId }),
        ...(guildId === undefined ? {} : { guildId }),
      }),
    );
    current = Exit.isSuccess(attached) ? attached.value : await refresh(current);
  }

  if (current.state === undefined) {
    const state = await Effect.runPromise(root.snapshot);
    const stored = await Effect.runPromiseExit(store.setState(current.id, current.version, state));
    current = Exit.isSuccess(stored) ? stored.value : await refresh(current);
  }

  root.setSessionVersion(current.version);
  host.setSessionVersion(current.version);

  return { message, root, session: current };
};
