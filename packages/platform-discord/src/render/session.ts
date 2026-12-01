import {
  makeSessionId,
  MessageSessionStore,
  mountBotMessage,
  SessionConflict,
  SessionStoreError,
  withLeaseOn,
  type AnyComponent,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import type { Renderer, View } from "@effect/ui";
import {
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Semaphore,
  type Layer as LayerType,
} from "effect";
import { create as createHost, type DiscordHost, layerFor as hostLayerFor } from "../host";
import type { DiscordInteraction, DiscordMessage } from "../model";
import type { DiscordMessageRoot } from "../host/root";
import { type DiscordMessageTarget, makeDiscordMessageTarget, MessageTarget } from "../host/target";
import type { InteractionRef, MessageRenderOptions } from "../types";
import type { DiscordWire } from "../wire";

interface MessageRootClientShape {
  addRoot(root: DiscordMessageRoot): unknown;
  removeInteractionListener(uuid: string): unknown;
  registerComponent?(key: string, component: AnyComponent): unknown;
}

/** The client capabilities a mounted message needs to register itself. */
export class MessageRootClient extends Context.Service<MessageRootClient, MessageRootClientShape>()(
  "@arona/platform-discord/MessageRootClient",
) {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isRootClient = (value: unknown): value is MessageRootClientShape =>
  isRecord(value) && "addRoot" in value && "removeInteractionListener" in value;

const clientOf = (ref: InteractionRef): MessageRootClientShape | undefined => {
  if (!isRecord(ref)) return undefined;
  const client = ref["client"];
  return isRootClient(client) ? client : undefined;
};

/** Rendering options shared by the gateway and Worker profiles. */
export interface MountWireOptions extends MessageRenderOptions {
  readonly layer?: LayerType.Layer<any, never, never> | undefined;
  /** Models from `Root.snapshot` to resume from. */
  readonly state?: Renderer.State | undefined;
  /** Serializer/modal adapter. */
  readonly wire?: DiscordWire | undefined;
}

const layerOf = <R>(
  target: DiscordMessageTarget,
  host: DiscordHost,
  extra: LayerType.Layer<R, never, never> | undefined,
): LayerType.Layer<any, never, never> => {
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
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountWireOptions = {},
) => {
  const target = makeDiscordMessageTarget(ref, options);
  const host = createHost(target, { wire });
  const layer = layerOf(target, host, options.layer);

  return Effect.gen(function* () {
    const contextual = yield* Effect.serviceOption(MessageRootClient);
    return yield* mountBotMessage<
      DiscordHost,
      DiscordMessage,
      import("../types").MessageSnapshot,
      DiscordInteraction,
      Props
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      layer,
      onInteraction: (interaction) =>
        host.dispatchInteraction(interaction).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logError("Discord interaction dispatch failed", cause),
          ),
        ),
      client: Option.getOrUndefined(contextual) ?? clientOf(ref),
      renderOptions: options,
      ...(options.state === undefined ? {} : { state: options.state }),
    });
  });
};

export interface SessionMountOptions extends MountWireOptions {
  /** Overrides the `MessageSessionStore` service from context. */
  readonly store?: MessageSessionStoreShape | undefined;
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

interface SessionMountResult {
  readonly message: DiscordMessage;
  readonly root: DiscordMessageRoot;
  readonly session: MessageSession;
}

const createSession = <Props>(
  options: SessionMountOptions,
  props: Props,
  now: number,
): MessageSession => {
  if (options.session !== undefined) return options.session;
  return {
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
  } satisfies MessageSession;
};

const refreshSession = (
  store: MessageSessionStoreShape,
  fallback: MessageSession,
): Effect.Effect<MessageSession, SessionStoreError> =>
  store.get(fallback.id).pipe(Effect.map((found) => Option.getOrElse(found, () => fallback)));

const attachSessionMessage = (
  store: MessageSessionStoreShape,
  current: MessageSession,
  message: DiscordMessage,
): Effect.Effect<MessageSession, SessionStoreError> =>
  Effect.gen(function* () {
    if (message.id === "" || current.message?.id === message.id) return current;
    const channelId = (message as { channelId?: string }).channelId;
    const guildId = (message as { guildId?: string }).guildId;
    const attached = yield* Effect.exit(
      store.attachMessage(current.id, {
        id: message.id,
        ...(channelId === undefined ? {} : { channelId }),
        ...(guildId === undefined ? {} : { guildId }),
      }),
    );
    return Exit.isSuccess(attached) ? attached.value : yield* refreshSession(store, current);
  });

const ensureStoredState = (
  store: MessageSessionStoreShape,
  root: DiscordMessageRoot,
  current: MessageSession,
): Effect.Effect<MessageSession, SessionStoreError> =>
  Effect.gen(function* () {
    if (current.state !== undefined) return current;
    const state = yield* root.snapshot;
    const stored = yield* Effect.exit(store.setState(current.id, current.version, state));
    return Exit.isSuccess(stored) ? stored.value : yield* refreshSession(store, current);
  });

interface LeaseContext {
  readonly store: MessageSessionStoreShape;
  readonly cursor: Ref.Ref<MessageSession>;
  readonly host: DiscordHost;
  readonly mounted: DiscordMessageRoot;
  readonly incoming: DiscordInteraction;
  readonly leaseTtlMs: number;
}

const recoverConflict = (context: LeaseContext, sessionId: string, error: SessionConflict) =>
  Effect.gen(function* () {
    // The message already shows the optimistic version. Re-point the host at
    // the stored version so the next interaction heals instead of colliding
    // with a version that was never committed.
    const latest = yield* context.store.get(sessionId);
    if (Option.isSome(latest)) {
      yield* Ref.set(context.cursor, latest.value);
      context.host.setSessionVersion(latest.value.version);
      context.mounted.setSessionVersion(latest.value.version);
    }
    return yield* error;
  });

const runInteraction = (context: LeaseContext) =>
  Effect.gen(function* () {
    const sessionId = (yield* Ref.get(context.cursor)).id;
    const claimed = yield* withLeaseOn(context.store, {
      sessionId,
      leaseTtlMs: context.leaseTtlMs,
      use: (lease) =>
        Effect.gen(function* () {
          const { host, mounted, incoming, store } = context;
          const latest = yield* store.get(sessionId);
          if (Option.isSome(latest)) yield* Ref.set(context.cursor, latest.value);
          const current = yield* Ref.get(context.cursor);

          const before = host.commits;
          host.setSessionVersion(current.version + 1);
          const handled = yield* host.dispatchInteraction(incoming);
          const reset = Effect.sync(() => {
            host.setSessionVersion(current.version);
            mounted.setSessionVersion(current.version);
          });
          if (!handled || host.commits === before || (yield* lease.lost)) {
            yield* reset;
            return;
          }

          const state = yield* mounted.snapshot;
          if (yield* lease.lost) {
            yield* reset;
            return;
          }

          const stored = yield* lease.update(sessionId, current.version, (session) => ({
            ...session,
            status: "active",
            state,
          }));
          yield* Ref.set(context.cursor, stored);
          mounted.setSessionVersion(stored.version);
          host.setSessionVersion(stored.version);
        }),
    }).pipe(
      Effect.catchTag("SessionConflict", (error) => recoverConflict(context, sessionId, error)),
    );

    if (Option.isNone(claimed)) {
      yield* Effect.logWarning(`Message session ${sessionId} is busy; retry the interaction`);
    }
  });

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
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: SessionMountOptions,
) =>
  Effect.gen(function* () {
    const storeOption =
      options.store === undefined
        ? yield* Effect.serviceOption(MessageSessionStore)
        : Option.some(options.store);
    if (Option.isNone(storeOption)) {
      return yield* new SessionStoreError({
        message: "mountSessionMessage requires a MessageSessionStore",
      });
    }
    const store = storeOption.value;
    const now = yield* Clock.currentTimeMillis;
    const session = createSession(options, props, now);

    if (options.session === undefined) {
      yield* store.create(session);
    }

    const target = makeDiscordMessageTarget(ref, options);
    const host = createHost(target, { wire });
    host.setSession({ id: session.id, version: session.version });

    const layer = layerOf(target, host, options.layer);
    const client = clientOf(ref);
    client?.registerComponent?.(options.componentKey, component);

    const cursor = yield* Ref.make(session);
    const lock = yield* Semaphore.make(1);
    const leaseTtlMs = options.leaseTtlMs ?? 10_000;

    const interaction = (incoming: DiscordInteraction, mounted: DiscordMessageRoot) =>
      lock
        .withPermits(1)(runInteraction({ store, cursor, host, mounted, incoming, leaseTtlMs }))
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Discord session interaction failed", cause),
          ),
        );

    const { message, root } = yield* mountBotMessage<
      DiscordHost,
      DiscordMessage,
      import("../types").MessageSnapshot,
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
      renderOptions: options,
      ...(session.state === undefined ? {} : { state: session.state }),
      session: { id: session.id, version: session.version },
    });

    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        let current = yield* Ref.get(cursor);
        current = yield* attachSessionMessage(store, current, message);
        current = yield* ensureStoredState(store, root, current);
        yield* Ref.set(cursor, current);
        root.setSessionVersion(current.version);
        host.setSessionVersion(current.version);
      }),
    );

    const stored = yield* Ref.get(cursor);
    return { message, root, session: stored } satisfies SessionMountResult;
  });
