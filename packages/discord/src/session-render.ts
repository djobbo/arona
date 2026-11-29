import {
  makeSessionId,
  mountBotMessage,
  SessionConflict,
  SessionStoreError,
  type MessageSession,
  type MessageSessionStoreShape,
  type MessageSessionStore,
} from "@arona/core";
import { type Component, type Renderer, type View } from "@effect/ui";
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schedule,
  Semaphore,
  type Layer as LayerType,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { create as createHost, type DiscordHost, layerFor as hostLayerFor } from "./host";
import type { DiscordInteraction, DiscordMessage } from "./model";
import type { DiscordMessageRoot } from "./root";
import { type DiscordMessageTarget, makeDiscordMessageTarget, MessageTarget } from "./target";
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
  isRecord(value) && "addRoot" in value && "removeInteractionListener" in value;

const clientOf = (ref: InteractionRef): RootClient | undefined => {
  if (!isRecord(ref)) return undefined;
  const client = ref["client"];
  return isRootClient(client) ? client : undefined;
};

/** Rendering options shared by the gateway and Worker profiles. */
export interface MountWireOptions extends MessageRenderOptions {
  readonly layer?: LayerType.Layer<any, any, any> | undefined;
  /** Models from `Root.snapshot` to resume from. */
  readonly state?: Renderer.State | undefined;
  /** Serializer/modal adapter. */
  readonly wire?: DiscordWire | undefined;
}

const layerOf = <R>(
  target: DiscordMessageTarget,
  host: DiscordHost,
  extra: LayerType.Layer<R, any, any> | undefined,
): LayerType.Layer<any, any, any> => {
  const base = hostLayerFor(host).pipe(Layer.provideMerge(MessageTarget.fromTarget(target)));
  return extra === undefined ? base : Layer.merge(base, extra);
};

/**
 * Mounts a component with a specific wire. This is the only implementation of
 * the non-session mount lifecycle; the gateway and Worker entry points just
 * choose a wire and re-export it.
 */
export const mountMessageWith = <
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
) => {
  const target = makeDiscordMessageTarget(ref, options);
  const host = createHost(target, { wire });
  const layer = layerOf(target, host, options.layer);

  return mountBotMessage<
    DiscordHost,
    DiscordMessage,
    import("./types").MessageSnapshot,
    DiscordInteraction,
    Props
  >({
    component,
    props,
    host,
    target,
    container: host.container,
    layer,
    onInteraction: (interaction) => host.dispatchInteraction(interaction).pipe(Effect.asVoid),
    client: clientOf(ref),
    ref,
    renderOptions: options,
    ...(options.state === undefined ? {} : { state: options.state }),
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
  readonly message: DiscordMessage;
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
export const mountSessionMessageWith = <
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
) =>
  Effect.gen(function* () {
    const store = options.store;
    const now = yield* Clock.currentTimeMillis;
    const session =
      options.session ??
      ({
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
      } satisfies MessageSession);

    if (options.session === undefined) {
      yield* store.create(session);
    }

    const target = makeDiscordMessageTarget(ref, options);
    const host = createHost(target, { wire });
    host.setSession({ id: session.id, version: session.version });

    const layer = layerOf(target, host, options.layer);
    const client = clientOf(ref);
    client?.registerComponent?.(options.componentKey, component);

    let current = session;
    const lock = Semaphore.makeUnsafe(1);
    const leaseTtlMs = options.leaseTtlMs ?? 10_000;

    const interaction = (incoming: DiscordInteraction, mounted: DiscordMessageRoot) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const sessionId = current.id;
          const owner = SecureRandom.uuidV4Unsafe();
          const acquired = yield* store.acquire(sessionId, owner, leaseTtlMs);
          if (!acquired) {
            return yield* Effect.logWarning(
              `Message session ${sessionId} is busy; retry the interaction`,
            );
          }

          const leaseLost = yield* Ref.make(false);
          return yield* Effect.scoped(
            Effect.gen(function* () {
              yield* store.renew(sessionId, owner, leaseTtlMs).pipe(
                Effect.repeat(Schedule.spaced(Duration.millis(Math.max(100, leaseTtlMs / 2)))),
                Effect.tap((renewed) => Ref.set(leaseLost, !renewed)),
                Effect.ignore,
                Effect.forkScoped,
              );

              // Another process may have committed while we were not holding
              // the lease. The lease makes this read stable for our write.
              const latest = yield* store.get(sessionId);
              if (Option.isSome(latest)) current = latest.value;

              const before = host.commits;
              host.setSessionVersion(current.version + 1);
              const handled = yield* host.dispatchInteraction(incoming);
              if (!handled || host.commits === before) {
                host.setSessionVersion(current.version);
                return;
              }
              if (yield* Ref.get(leaseLost)) {
                host.setSessionVersion(current.version);
                return;
              }

              const state = yield* mounted.snapshot;
              if (yield* Ref.get(leaseLost)) {
                host.setSessionVersion(current.version);
                return;
              }

              current = yield* store.update(sessionId, current.version, (stored) => ({
                ...stored,
                status: "active",
                state,
              }));
              mounted.setSessionVersion(current.version);
              host.setSessionVersion(current.version);
            }),
          ).pipe(
            Effect.catchTag("SessionConflict", (error) =>
              Effect.gen(function* () {
                // The message already shows the optimistic version. Re-point
                // the host at the stored version so the next interaction heals
                // instead of colliding with a version that was never committed.
                const latest = yield* store.get(sessionId);
                if (Option.isSome(latest)) {
                  current = latest.value;
                  host.setSessionVersion(current.version);
                  mounted.setSessionVersion(current.version);
                }
                return yield* error;
              }),
            ),
            Effect.ensuring(
              store
                .release(sessionId, owner)
                .pipe(
                  Effect.catchCause((cause) => Effect.logWarning("Session lease release", cause)),
                ),
            ),
          );
        }),
      );

    const { message, root } = yield* mountBotMessage<
      DiscordHost,
      DiscordMessage,
      import("./types").MessageSnapshot,
      DiscordInteraction,
      Props
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      layer,
      onInteraction: interaction,
      client,
      ref,
      renderOptions: options,
      ...(session.state === undefined ? {} : { state: session.state }),
      session: { id: session.id, version: session.version },
    });

    const refresh = (fallback: MessageSession): Effect.Effect<MessageSession, SessionStoreError> =>
      store.get(fallback.id).pipe(Effect.map((found) => Option.getOrElse(found, () => fallback)));

    if (message.id !== "" && current.message?.id !== message.id) {
      const channelId = (message as { channelId?: string }).channelId;
      const guildId = (message as { guildId?: string }).guildId;
      const attached = yield* Effect.exit(
        store.attachMessage(current.id, {
          id: message.id,
          ...(channelId === undefined ? {} : { channelId }),
          ...(guildId === undefined ? {} : { guildId }),
        }),
      );
      current = Exit.isSuccess(attached) ? attached.value : yield* refresh(current);
    }

    if (current.state === undefined) {
      const state = yield* root.snapshot;
      const stored = yield* Effect.exit(store.setState(current.id, current.version, state));
      current = Exit.isSuccess(stored) ? stored.value : yield* refresh(current);
    }

    root.setSessionVersion(current.version);
    host.setSessionVersion(current.version);

    return { message, root, session: current } satisfies SessionMountResult;
  });

/** Re-exports the store service type for generated docs. */
export type SessionStore = MessageSessionStore["Service"];
