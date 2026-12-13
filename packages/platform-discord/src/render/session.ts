import {
  alreadyFired,
  asStrongStore,
  bindMessageTimers,
  makeSessionId,
  makeTimers,
  parseInteractionId,
  MessageRootClient,
  MessageSessionStore,
  mountBotMessage,
  paintMessageSnapshot,
  RootSend,
  scheduleTimers,
  SessionConflict,
  SessionStoreError,
  TimersLayer,
  upsertTimer,
  withLeaseWithin,
  type AnyComponent,
  type MessageSession,
  type StrongMessageSessionStore,
  type TimersShape,
} from "@arona/core";
import { Renderer, type View } from "effect/ui";
import {
  Clock,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Semaphore,
  type Layer as LayerType,
} from "effect";
import { createCapture, createWithWire as createHost, DiscordHost } from "../host";
import type { DiscordInteraction, DiscordMessage } from "../model";
import type { DiscordMessageRoot } from "../host/root";
import { type DiscordMessageTarget, makeDiscordMessageTarget, MessageTarget } from "../host/target";
import { BuildId } from "../build";
import type { InteractionRef, MessageRenderOptions, MessageSnapshot } from "../types";
import type { DiscordWire } from "../wire";

/** Rendering options shared by the gateway and Worker profiles. */
export interface MountWireOptions<LayerR = never, LayerE = never> extends MessageRenderOptions {
  /**
   * Application layers for the component tree. Requirements and errors
   * propagate to the mount effect instead of being erased.
   */
  readonly layer?: LayerType.Layer<any, LayerE, LayerR> | undefined;
  /**
   * A self-contained layer for time travel. Paint runs outside the mount, so
   * it cannot provide application requirements; pass this when `layer` needs
   * services if the message should stay paintable.
   */
  readonly paintLayer?: LayerType.Layer<any, never, never> | undefined;
  /** Models from `Root.snapshot` to resume from. */
  readonly state?: Renderer.State | undefined;
}

const layerOf = <LayerR, LayerE>(
  target: DiscordMessageTarget,
  host: DiscordHost,
  extra: LayerType.Layer<any, LayerE, LayerR> | undefined,
  timers: TimersShape,
) => {
  const base = Layer.merge(
    DiscordHost.layerFrom(host).pipe(Layer.provideMerge(MessageTarget.layerFrom(target))),
    TimersLayer(timers),
  );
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
  LayerR = never,
  LayerE = never,
>(
  wire: DiscordWire,
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountWireOptions<LayerR, LayerE> = {},
) =>
  Effect.gen(function* () {
    const target = makeDiscordMessageTarget(ref, options);
    const host = createHost(target, wire);
    const timers = makeTimers({ origin: yield* Clock.currentTimeMillis });
    const layer = layerOf(target, host, options.layer, timers);
    const paint =
      options.layer !== undefined && options.paintLayer === undefined
        ? undefined
        : (state: (path: string) => Renderer.Recorded | undefined) =>
            paintMessageSnapshot({
              component,
              props,
              state,
              capture: createCapture(wire),
              layerFor: (capture) =>
                layerOf(target, capture, options.paintLayer, makeTimers({ origin: 0 })),
              target,
              session: host.session,
            });

    const mounted = yield* mountBotMessage<
      DiscordHost,
      DiscordMessage,
      MessageSnapshot,
      DiscordInteraction,
      Props,
      LayerR,
      LayerE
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
      renderOptions: options,
      timers,
      ...(paint === undefined ? {} : { paint }),
      ...(options.state === undefined ? {} : { state: options.state }),
    });

    yield* bindMessageTimers(timers, mounted.root, host);
    yield* scheduleTimers(timers, mounted.root, options.timers);
    return mounted;
  });

export interface SessionMountOptions<LayerR = never, LayerE = never> extends MountWireOptions<
  LayerR,
  LayerE
> {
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
  /**
   * How long an interaction waits for a busy writer before it is dropped.
   * Defaults to 1 second, well inside Discord's callback budget.
   */
  readonly interactionWindowMs?: number;
  /** Delay between lease attempts while waiting. Defaults to 50 ms. */
  readonly interactionRetryMs?: number;
}

interface SessionMountResult {
  readonly message: DiscordMessage;
  readonly root: DiscordMessageRoot;
  readonly session: MessageSession;
}

const createSession = <Props, LayerR, LayerE>(
  options: SessionMountOptions<LayerR, LayerE>,
  props: Props,
  now: number,
  build: string,
): MessageSession => {
  if (options.session !== undefined) return options.session;
  return {
    id: options.id ?? makeSessionId(),
    version: 0,
    status: "pending",
    component: options.componentKey,
    build,
    props: options.sessionProps ?? props,
    state: undefined,
    ephemeral: options.ephemeral ?? false,
    createdAt: now,
    updatedAt: now,
    ...(options.ttl === undefined ? {} : { expiresAt: now + options.ttl }),
  } satisfies MessageSession;
};

const refreshSession = (
  store: StrongMessageSessionStore,
  fallback: MessageSession,
): Effect.Effect<MessageSession, SessionStoreError> =>
  store.get(fallback.id).pipe(Effect.map((found) => Option.getOrElse(found, () => fallback)));

const attachSessionMessage = (
  store: StrongMessageSessionStore,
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
  store: StrongMessageSessionStore,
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
  readonly store: StrongMessageSessionStore;
  readonly cursor: Ref.Ref<MessageSession>;
  readonly host: DiscordHost;
  readonly mounted: DiscordMessageRoot;
  readonly incoming: DiscordInteraction;
  readonly leaseTtlMs: number;
  readonly interactionWindowMs: number | undefined;
  readonly interactionRetryMs: number | undefined;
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

/** The platform interaction id, when a transport supplies one. */
const interactionIdOf = (interaction: DiscordInteraction): string | undefined =>
  typeof interaction.id === "string" && interaction.id.length > 0 ? interaction.id : undefined;

/**
 * Acknowledges an interaction that must not reach the component.
 *
 * Duplicate deliveries and stale replays still expect a callback from Discord,
 * so the press is answered without running the handler.
 */
const acknowledgeUnhandled = (interaction: DiscordInteraction): Effect.Effect<void> => {
  if (!interaction.isRepliable() || interaction.replied || interaction.deferred) return Effect.void;
  return interaction.deferUpdate.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Discord session interaction could not be acknowledged", cause),
    ),
  );
};

const runInteraction = (context: LeaseContext) =>
  Effect.gen(function* () {
    const sessionId = (yield* Ref.get(context.cursor)).id;
    const incomingId = interactionIdOf(context.incoming);
    const claimed = yield* withLeaseWithin(context.store, {
      sessionId,
      leaseTtlMs: context.leaseTtlMs,
      ...(context.interactionWindowMs === undefined
        ? {}
        : { windowMs: context.interactionWindowMs }),
      ...(context.interactionRetryMs === undefined
        ? {}
        : { retryDelayMs: context.interactionRetryMs }),
      use: (lease) =>
        Effect.gen(function* () {
          const { host, mounted, incoming, store } = context;
          const latest = yield* store.get(sessionId);
          if (Option.isSome(latest)) yield* Ref.set(context.cursor, latest.value);
          const current = yield* Ref.get(context.cursor);

          // Discord (and a proxy in front of the endpoint) can deliver the same
          // interaction more than once. The record remembers the last id that
          // committed, so a replay is acknowledged without running the handler
          // a second time. The check is inside the lease, so two workers racing
          // the same delivery still run the body once.
          if (incomingId !== undefined && current.lastInteractionId === incomingId) {
            yield* acknowledgeUnhandled(incoming);
            return;
          }

          // The custom id carries the version the message was painted with.
          // Re-check it inside the lease: another writer may have committed
          // after the client read the session but before this lease. Running
          // the stale tree would overwrite that newer state with an older one.
          const incomingVersion =
            incomingId === undefined ? undefined : parseInteractionId(incomingId)?.version;
          if (incomingVersion !== undefined && incomingVersion !== current.version) {
            yield* acknowledgeUnhandled(incoming);
            return;
          }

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
            ...(incomingId === undefined ? {} : { lastInteractionId: incomingId }),
          }));
          yield* Ref.set(context.cursor, stored);
          mounted.setSessionVersion(stored.version);
          host.setSessionVersion(stored.version);
        }),
    }).pipe(
      Effect.catchTag("SessionConflict", (error) => recoverConflict(context, sessionId, error)),
    );

    if (Option.isNone(claimed)) {
      yield* Effect.logWarning(
        `Message session ${sessionId} stayed busy beyond the interaction window; acknowledging the press`,
      );
      yield* acknowledgeUnhandled(context.incoming);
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
  LayerR = never,
  LayerE = never,
>(
  wire: DiscordWire,
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: SessionMountOptions<LayerR, LayerE>,
) =>
  Effect.gen(function* () {
    // Resumable sessions need compare-and-set. Refuse an eventually consistent
    // store here instead of letting two workers overwrite each other's state.
    const store = yield* asStrongStore(yield* MessageSessionStore);
    const now = yield* Clock.currentTimeMillis;
    const build = options.build ?? Option.getOrUndefined(yield* BuildId) ?? "";
    const created = createSession(options, props, now, build);

    if (options.session === undefined) {
      yield* store.create(created);
    }

    const timers = makeTimers({ origin: created.createdAt, records: created.timers ?? [] });
    let session = created;

    if (options.timers !== undefined && options.timers.length > 0) {
      yield* Effect.forEach(options.timers, (timer) => timers.declare(timer), { discard: true });
      if (options.session === undefined) {
        // Persist the initial ledger before the first render so a restart can
        // restore declarations that have not fired yet. The version bump
        // happens before the message is sent, so its ids stay current.
        const stored = yield* store
          .update(session.id, session.version, (current) => ({
            ...current,
            timers: timers.records(),
          }))
          .pipe(
            Effect.asSome,
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not store the initial timer ledger", cause).pipe(
                Effect.as(Option.none<MessageSession>()),
              ),
            ),
          );
        if (Option.isSome(stored)) session = stored.value;
      }
    }

    const target = makeDiscordMessageTarget(ref, options);
    const host = createHost(target, wire);
    host.setSession({ id: session.id, version: session.version });

    const layer = layerOf(target, host, options.layer, timers);
    const paint =
      options.layer !== undefined && options.paintLayer === undefined
        ? undefined
        : (state: (path: string) => Renderer.Recorded | undefined) =>
            paintMessageSnapshot({
              component,
              props,
              state,
              capture: createCapture(wire),
              layerFor: (capture) =>
                layerOf(target, capture, options.paintLayer, makeTimers({ origin: 0 })),
              target,
              session: host.session,
            });
    const contextualClient = yield* Effect.serviceOption(MessageRootClient);
    const client = Option.getOrUndefined(contextualClient);
    client?.registerComponent?.(options.componentKey, component);

    const cursor = yield* Ref.make(session);
    const lock = yield* Semaphore.make(1);
    const leaseTtlMs = options.leaseTtlMs ?? 10_000;

    const interaction = (incoming: DiscordInteraction, mounted: DiscordMessageRoot) =>
      lock
        .withPermits(1)(
          runInteraction({
            store,
            cursor,
            host,
            mounted,
            incoming,
            leaseTtlMs,
            interactionWindowMs: options.interactionWindowMs,
            interactionRetryMs: options.interactionRetryMs,
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Discord session interaction failed", cause),
          ),
        );

    const { message, root } = yield* mountBotMessage<
      DiscordHost,
      DiscordMessage,
      MessageSnapshot,
      DiscordInteraction,
      Props,
      LayerR,
      LayerE
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      layer,
      onInteraction: interaction,
      renderOptions: options,
      timers,
      ...(paint === undefined ? {} : { paint }),
      ...(session.state === undefined ? {} : { state: session.state }),
      session: { id: session.id, version: session.version },
    }).pipe(
      Effect.onError(() =>
        options.session !== undefined
          ? Effect.logWarning(
              `A resumed session ${session.id} failed to mount; leaving it active for the next delivery`,
            )
          : store
              .close(session.id)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Could not close a failed session mount", cause),
                ),
              ),
      ),
    );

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

    yield* timers.bind((timer) =>
      lock
        .withPermits(1)(
          Effect.gen(function* () {
            const sessionId = (yield* Ref.get(cursor)).id;
            const fired = yield* withLeaseWithin(store, {
              sessionId,
              leaseTtlMs,
              ...(options.interactionWindowMs === undefined
                ? {}
                : { windowMs: options.interactionWindowMs }),
              ...(options.interactionRetryMs === undefined
                ? {}
                : { retryDelayMs: options.interactionRetryMs }),
              use: (lease) =>
                Effect.gen(function* () {
                  const latest = yield* store.get(sessionId);
                  if (Option.isSome(latest)) yield* Ref.set(cursor, latest.value);
                  const current = yield* Ref.get(cursor);
                  const storedTimer = current.timers?.find((each) => each.id === timer.id);
                  // Another writer already settled this occurrence; report it
                  // as fired so this runtime advances instead of retrying it.
                  if (alreadyFired(storedTimer, timer)) return true;

                  const reset = () =>
                    Effect.sync(() => {
                      host.setSessionVersion(current.version);
                      root.setSessionVersion(current.version);
                    });

                  const before = host.commits;
                  host.setSessionVersion(current.version + 1);
                  const sent = root.send(timer.message);
                  if (RootSend.$is("Closed")(sent)) {
                    yield* reset();
                    return false;
                  }
                  if (RootSend.$is("Rejected")(sent)) {
                    yield* Effect.logWarning(
                      `Timer ${timer.id} did not match the component message schema`,
                    );
                  } else {
                    yield* host.waitForCommit(before, 1_000);
                    if (host.commits === before || (yield* lease.lost)) {
                      yield* reset();
                      return false;
                    }
                  }

                  const state = yield* root.snapshot;
                  if (yield* lease.lost) {
                    yield* reset();
                    return false;
                  }

                  const updated = yield* lease.update(sessionId, current.version, (session) => ({
                    ...session,
                    status: "active",
                    state,
                    timers: upsertTimer(session.timers, timer),
                  }));
                  yield* Ref.set(cursor, updated);
                  root.setSessionVersion(updated.version);
                  host.setSessionVersion(updated.version);
                  return true;
                }),
            });

            if (Option.isNone(fired)) {
              yield* Effect.logWarning(`Timer ${timer.id} stayed busy; dropping this occurrence`);
              return false;
            }
            return fired.value;
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Discord timer fire failed", cause).pipe(Effect.as(false)),
          ),
        ),
    );

    yield* scheduleTimers(timers, root, options.timers);

    const stored = yield* Ref.get(cursor);
    return { message, root, session: stored } satisfies SessionMountResult;
  });

/** Binds `mountMessageWith` to a wire, so each entry point only exposes the wire it uses. */
export const mountMessageOn =
  (wire: DiscordWire) =>
  <
    Name extends string,
    Props,
    Model,
    Msg,
    Events,
    R,
    V extends View.Elements,
    LayerR = never,
    LayerE = never,
  >(
    ref: InteractionRef,
    component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
    props: Props,
    options: MountWireOptions<LayerR, LayerE> = {},
  ) =>
    mountMessageWith(wire, ref, component, props, options);

/** Binds `mountSessionMessageWith` to a wire. */
export const mountSessionMessageOn =
  (wire: DiscordWire) =>
  <
    Name extends string,
    Props,
    Model,
    Msg,
    Events,
    R,
    V extends View.Elements,
    LayerR = never,
    LayerE = never,
  >(
    ref: InteractionRef,
    component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
    props: Props,
    options: SessionMountOptions<LayerR, LayerE>,
  ) =>
    mountSessionMessageWith(wire, ref, component, props, options);
