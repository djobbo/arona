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

interface SessionMountResult {
  readonly message: DiscordMessage;
  readonly root: DiscordMessageRoot;
  readonly session: MessageSession;
}

interface SessionCursor {
  current: MessageSession;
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
  readonly cursor: SessionCursor;
  readonly host: DiscordHost;
  readonly mounted: DiscordMessageRoot;
  readonly incoming: DiscordInteraction;
  readonly leaseTtlMs: number;
}

const resetVersion = (context: LeaseContext): void => {
  context.host.setSessionVersion(context.cursor.current.version);
};

const commitUnderLease = (
  context: LeaseContext,
  sessionId: string,
  owner: string,
  leaseLost: Ref.Ref<boolean>,
) =>
  Effect.gen(function* () {
    const { cursor, host, mounted, incoming, store } = context;
    yield* store.renew(sessionId, owner, context.leaseTtlMs).pipe(
      Effect.repeat(Schedule.spaced(Duration.millis(Math.max(100, context.leaseTtlMs / 2)))),
      Effect.tap((renewed) => Ref.set(leaseLost, !renewed)),
      Effect.ignore,
      Effect.forkScoped,
    );

    // Another process may have committed while we were not holding the lease.
    // The lease makes this read stable for our write.
    const latest = yield* store.get(sessionId);
    if (Option.isSome(latest)) cursor.current = latest.value;

    const before = host.commits;
    host.setSessionVersion(cursor.current.version + 1);
    const handled = yield* host.dispatchInteraction(incoming);
    if (!handled || host.commits === before) {
      resetVersion(context);
      return;
    }
    if (yield* Ref.get(leaseLost)) {
      resetVersion(context);
      return;
    }

    const state = yield* mounted.snapshot;
    if (yield* Ref.get(leaseLost)) {
      resetVersion(context);
      return;
    }

    cursor.current = yield* store.update(sessionId, cursor.current.version, (stored) => ({
      ...stored,
      status: "active",
      state,
    }));
    mounted.setSessionVersion(cursor.current.version);
    host.setSessionVersion(cursor.current.version);
  });

const recoverConflict = (context: LeaseContext, sessionId: string, error: SessionConflict) =>
  Effect.gen(function* () {
    // The message already shows the optimistic version. Re-point the host at
    // the stored version so the next interaction heals instead of colliding
    // with a version that was never committed.
    const latest = yield* context.store.get(sessionId);
    if (Option.isSome(latest)) {
      context.cursor.current = latest.value;
      context.host.setSessionVersion(context.cursor.current.version);
      context.mounted.setSessionVersion(context.cursor.current.version);
    }
    return yield* error;
  });

const runInteraction = (context: LeaseContext) =>
  Effect.gen(function* () {
    const sessionId = context.cursor.current.id;
    const owner = SecureRandom.uuidV4Unsafe();
    const acquired = yield* context.store.acquire(sessionId, owner, context.leaseTtlMs);
    if (!acquired) {
      return yield* Effect.logWarning(
        `Message session ${sessionId} is busy; retry the interaction`,
      );
    }

    const leaseLost = yield* Ref.make(false);
    return yield* Effect.scoped(commitUnderLease(context, sessionId, owner, leaseLost)).pipe(
      Effect.catchTag("SessionConflict", (error) => recoverConflict(context, sessionId, error)),
      Effect.ensuring(
        context.store
          .release(sessionId, owner)
          .pipe(Effect.catchCause((cause) => Effect.logWarning("Session lease release", cause))),
      ),
    );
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
  component: SessionComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: SessionMountOptions,
) =>
  Effect.gen(function* () {
    const store = options.store;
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

    const cursor: SessionCursor = { current: session };
    const lock = Semaphore.makeUnsafe(1);
    const leaseTtlMs = options.leaseTtlMs ?? 10_000;

    const interaction = (incoming: DiscordInteraction, mounted: DiscordMessageRoot) =>
      lock.withPermits(1)(runInteraction({ store, cursor, host, mounted, incoming, leaseTtlMs }));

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

    cursor.current = yield* attachSessionMessage(store, cursor.current, message);
    cursor.current = yield* ensureStoredState(store, root, cursor.current);

    root.setSessionVersion(cursor.current.version);
    host.setSessionVersion(cursor.current.version);

    return { message, root, session: cursor.current } satisfies SessionMountResult;
  });
