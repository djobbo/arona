import { type Component, Renderer, type View } from "effect/ui";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  type Layer as LayerType,
  Schema,
  Scope,
} from "effect";
import { Controllables, toControllable } from "./control";
import {
  BotMessageRoot,
  componentNameOf,
  MessageRootClient,
  platformOf,
  type MessageRenderOptions,
  type RootSession,
} from "./index";
import type { BotMessageTarget, MessageTarget } from "./target";
import { MessageErrorCode, MessageRepair, MessageTargetError } from "./target";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "../telemetry";
import { CodedErrorFields } from "../error";
import type { AnyComponent } from "../component";
import type { HostSession } from "../host";
import { bindMessageTimers, scheduleTimers, type TimerOptions, type TimersShape } from "./timers";

/** The renderer could not be mounted or its first target message failed. */
export class MessageMountError extends Schema.TaggedError<
  MessageMountError,
  { readonly brand: unique symbol }
>()("MessageMountError", {
  message: Schema.String,
  cause: Schema.Defect(),
  ...CodedErrorFields,
}) {}

/**
 * A platform host that can render one frozen tree into a snapshot without
 * sending it. Platform hosts expose this shape.
 */
export interface SnapshotCapture<Snapshot> {
  readonly container: unknown;
  setSession(session: HostSession | null): void;
  snapshot(inert?: boolean): Snapshot;
}

export interface PaintMessageOptions<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  Message,
  Snapshot,
  Capture extends SnapshotCapture<Snapshot>,
> {
  readonly component: AnyComponent<Name, Props, Model, Msg, Events, R, V>;
  readonly props: Props;
  readonly state: (path: string) => Renderer.Recorded | undefined;
  readonly capture: Capture;
  /**
   * Builds the layer around the capture host, not the live host. Its services
   * are opaque because `effect/ui` erases the component's `R` through
   * `AnyComponent`; it must be self-contained for paint.
   */
  readonly layerFor: (capture: Capture) => LayerType.Layer<any, never, never>;
  readonly target: BotMessageTarget<Message, Snapshot>;
  /** The session the capture host stamps on generated interaction ids. */
  readonly session?: HostSession | null | undefined;
}

/**
 * Paints a historical state into a platform message.
 *
 * The copy is inert: `Renderer.paint` runs no Command, Subscription, query
 * fetch or Layer build, and `snapshot(true)` disables its controls so none can
 * route to the live root. The result replaces the live message through
 * `target.paint` and reports what the frozen copy could not show.
 */
export const paintMessageSnapshot = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  Message,
  Snapshot,
  Capture extends SnapshotCapture<Snapshot>,
>(
  options: PaintMessageOptions<Name, Props, Model, Msg, Events, R, V, Message, Snapshot, Capture>,
): Effect.Effect<Renderer.Painted, MessageTargetError> =>
  Effect.scoped(
    Effect.gen(function* () {
      if (options.session !== undefined) options.capture.setSession(options.session);
      const painted = yield* Renderer.paint(
        options.component,
        options.props,
        options.capture.container,
        options.state,
      ).pipe(Effect.provide(options.layerFor(options.capture)));
      const snapshot = options.capture.snapshot(true);
      if (options.target.paint !== undefined) yield* options.target.paint(snapshot);
      return painted;
    }),
  );

export interface MountBotMessageOptions<
  Host,
  Message,
  Snapshot,
  Interaction,
  Props,
  R = never,
  E = never,
> {
  readonly component: AnyComponent;
  readonly props: Props;
  readonly host: Host;
  readonly target: MessageTarget<Message, Snapshot>;
  readonly container: unknown;
  /**
   * Renderer, host and application layers for this message. Requirements and
   * errors stay honest; the provided services are opaque to Arona because
   * `effect/ui` erases the component's `R` through `AnyComponent`.
   */
  readonly layer: LayerType.Layer<any, E, R>;
  readonly onInteraction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void>;
  readonly renderOptions: MessageRenderOptions;
  /** Models from `Root.snapshot` to resume instead of calling `init`. */
  readonly state?: Renderer.State | undefined;
  /** Binds the root and host to a resumable message session. */
  readonly session?: RootSession | undefined;
  /** Durable timers attached to this mounted component, for inspection. */
  readonly timers?: TimersShape | undefined;
  /** Sends a historical state to the platform message for time travel. */
  readonly paint?:
    | ((
        state: (path: string) => Renderer.Recorded | undefined,
      ) => Effect.Effect<Renderer.Painted, MessageTargetError>)
    | undefined;
}

/**
 * Scoped form of `mountBotMessage`: the root closes when the surrounding Scope
 * closes.
 */
export const mountBotMessageScoped = <
  Host,
  Message,
  Snapshot,
  Interaction,
  Props,
  R = never,
  E = never,
>(
  options: MountBotMessageOptions<Host, Message, Snapshot, Interaction, Props, R, E>,
): Effect.Effect<
  {
    readonly message: Message;
    readonly root: BotMessageRoot<Host, Message, Snapshot, Interaction>;
  },
  MessageTargetError | MessageMountError | E,
  R | Scope.Scope
> => Effect.acquireRelease(mountBotMessage(options), ({ root }) => root.close);

interface SessionBindable {
  setSession(session: RootSession): void;
}

const isSessionBindable = (value: unknown): value is SessionBindable =>
  Predicate.isObject(value) && typeof value["setSession"] === "function";

interface Committable {
  readonly commit: () => void;
}

const isCommittable = (value: unknown): value is Committable =>
  Predicate.isObject(value) && typeof value["commit"] === "function";

/**
 * Bridges `Renderer.mount`'s conditional `PropsInput` limitation: the mount
 * options are erased to `AnyComponent`, Arona only mounts plain props, and the
 * assertion has no runtime effect.
 */
const mountProps = (props: unknown): Component.PropsInput<unknown> =>
  props as Component.PropsInput<unknown>;

/**
 * Shared message lifecycle for node-based bot platforms.
 *
 * It mounts the component tree in a fiber owned by the returned root's Scope,
 * waits for the platform target's first message, and returns an explicitly
 * closable root. Closing the root closes the Scope, which releases the
 * renderer, query cache, target fiber and every Layer built for the message.
 */
export const mountBotMessage = <Host, Message, Snapshot, Interaction, Props, R = never, E = never>(
  options: MountBotMessageOptions<Host, Message, Snapshot, Interaction, Props, R, E>,
): Effect.Effect<
  {
    readonly message: Message;
    readonly root: BotMessageRoot<Host, Message, Snapshot, Interaction>;
  },
  MessageTargetError | MessageMountError | E,
  R
> =>
  Effect.gen(function* () {
    const { target, host, container, layer, onInteraction } = options;
    const platform = platformOf(host);
    const component = componentNameOf(options.component);
    const attributes = {
      "messaging.system": platform,
      "arona.component": component,
    };

    const contextualClient = yield* Effect.serviceOption(MessageRootClient);
    const client = Option.getOrUndefined(contextualClient);
    const controllables = yield* Controllables;
    if (options.session !== undefined && isSessionBindable(host)) {
      host.setSession(options.session);
    }

    const scope = yield* Scope.make();

    return yield* Effect.gen(function* () {
      const mounted = yield* Deferred.make<Renderer.Root<any, any>, MessageMountError>();

      const program = Effect.gen(function* () {
        const root = yield* withSpan(
          // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- effect/ui erases the component's service type through AnyComponent; the supplied layer provides it here.
          Renderer.mount(options.component, mountProps(options.props), container, {
            state: options.state,
          }),
          TelemetrySpans.messageMount,
          { attributes },
        );
        yield* Deferred.succeed(mounted, root);
        return yield* target.run;
      }).pipe(
        Effect.scoped,
        Effect.provide(layer),
        Effect.catchCause((cause) =>
          Deferred.fail(
            mounted,
            new MessageMountError({
              message: "Message renderer stopped before it mounted",
              cause: Cause.squash(cause),
              code: MessageErrorCode.mount,
              repair: MessageRepair.mount,
            }),
          ).pipe(Effect.andThen(Effect.failCause(cause))),
        ),
      );

      yield* Effect.forkIn(scope)(program);
      const rendered = yield* Deferred.await(mounted);

      const message = yield* target.ready.pipe(
        Effect.tapError(() =>
          count(TelemetryMetrics.messageErrors, 1, {
            ...attributes,
            "arona.stage": "mount",
          }),
        ),
      );

      yield* count(TelemetryMetrics.messagesMounted, 1, attributes);

      const root = BotMessageRoot.make<Host, Message, Snapshot, Interaction>({
        scope,
        host,
        target,
        client,
        interaction: onInteraction,
        // Timer declarations are typed by the platform component, but
        // `AnyComponent` erases `Msg` here. The component's own message
        // Schema is the authority, so validate before dispatching.
        send: (message) => {
          if (!Schema.is(options.component.message)(message)) return false;
          rendered.send(message);
          return true;
        },
        ...(options.timers === undefined ? {} : { timers: options.timers }),
        snapshot: rendered.snapshot,
        ...(isCommittable(host) ? { refresh: () => host.commit() } : {}),
        ...(options.session === undefined ? {} : { session: options.session }),
      });

      if (controllables.enabled) {
        const timers = options.timers;
        const unregister = controllables.register(
          toControllable(rendered, {
            pause: () => root.pause(),
            resume: () => root.resume(),
            paint: options.paint,
            ...(timers === undefined ? {} : { timers: () => timers.pending() }),
          }),
        );
        yield* Scope.addFinalizer(scope, Effect.sync(unregister));
      }

      client?.addRoot?.(root);

      if (options.renderOptions.unmountAfter !== undefined) {
        yield* Effect.forkIn(scope)(
          Effect.sleep(options.renderOptions.unmountAfter).pipe(Effect.andThen(root.close)),
        );
      }

      return { message, root };
    }).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
  });

/** The commit surface durable timers need from their host. */
export interface TimerHost {
  readonly commits: number;
  waitForCommit(after: number, timeoutMs?: number): Effect.Effect<void>;
}

export interface MountPlatformMessageOptions<
  Host extends TimerHost,
  Message,
  Snapshot,
  Interaction,
  Props,
  R = never,
  E = never,
  Capture extends SnapshotCapture<Snapshot> = SnapshotCapture<Snapshot>,
> {
  readonly component: AnyComponent;
  readonly props: Props;
  readonly host: Host;
  readonly target: BotMessageTarget<Message, Snapshot>;
  readonly container: unknown;
  /** Host, target and timer services the live mount provides. */
  readonly baseLayer: LayerType.Layer<any, never, never>;
  /**
   * Application services for the component tree. The component's provided
   * services are erased through `AnyComponent`, so the mount treats this layer
   * as opaque and only forwards its requirements and errors.
   */
  readonly layer?: LayerType.Layer<never, E, R> | undefined;
  /** A fresh host for each historical copy, which must not share live nodes. */
  readonly createCapture: () => Capture;
  /** The services a historical capture host needs; paint provides no app layer. */
  readonly captureLayer: (capture: NoInfer<Capture>) => LayerType.Layer<any, never, never>;
  /** Extra services a frozen copy needs when the live mount has an app layer. */
  readonly paintLayer?: LayerType.Layer<never, never, never> | undefined;
  /** The session the capture host stamps on generated interaction ids. */
  readonly paintSession?: HostSession | null | undefined;
  readonly onInteraction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void>;
  readonly renderOptions: MessageRenderOptions;
  readonly state?: Renderer.State | undefined;
  readonly session?: RootSession | undefined;
  /** Timers available to the mounted component. */
  readonly timers?: TimersShape | undefined;
  /**
   * Binds and schedules `timers` after the root exists. Session mounts bind
   * their own timer dispatch and therefore leave this off.
   */
  readonly bindTimers?: boolean | undefined;
  /** Declarations scheduled when `bindTimers` is on. */
  readonly timerDeclarations?: ReadonlyArray<TimerOptions<unknown>> | undefined;
}

/**
 * Mounts a platform message with the shared paint and timer lifecycle.
 *
 * Platforms choose their host, target and services; this keeps the rules they
 * must all follow in one place: paint is unavailable when an application layer
 * is supplied without a self-contained paint layer, and durable timers bind
 * after the root exists.
 */
export const mountPlatformMessage = <
  Host extends TimerHost,
  Message,
  Snapshot,
  Interaction,
  Props,
  R = never,
  E = never,
  Capture extends SnapshotCapture<Snapshot> = SnapshotCapture<Snapshot>,
>(
  options: MountPlatformMessageOptions<Host, Message, Snapshot, Interaction, Props, R, E, Capture>,
): Effect.Effect<
  {
    readonly message: Message;
    readonly root: BotMessageRoot<Host, Message, Snapshot, Interaction>;
  },
  MessageTargetError | MessageMountError | E,
  R
> =>
  Effect.gen(function* () {
    const layer =
      options.layer === undefined
        ? options.baseLayer
        : Layer.merge(options.baseLayer, options.layer);
    const paint =
      options.layer !== undefined && options.paintLayer === undefined
        ? undefined
        : (state: (path: string) => Renderer.Recorded | undefined) =>
            paintMessageSnapshot({
              component: options.component,
              props: options.props,
              state,
              capture: options.createCapture(),
              layerFor: (capture) =>
                options.paintLayer === undefined
                  ? options.captureLayer(capture)
                  : Layer.merge(options.captureLayer(capture), options.paintLayer),
              target: options.target,
              session: options.paintSession,
            });

    const mounted = yield* mountBotMessage<Host, Message, Snapshot, Interaction, Props, R, E>({
      component: options.component,
      props: options.props,
      host: options.host,
      target: options.target,
      container: options.container,
      layer,
      onInteraction: options.onInteraction,
      renderOptions: options.renderOptions,
      ...(options.timers === undefined ? {} : { timers: options.timers }),
      ...(options.state === undefined ? {} : { state: options.state }),
      ...(options.session === undefined ? {} : { session: options.session }),
      ...(paint === undefined ? {} : { paint }),
    });

    if (options.bindTimers === true && options.timers !== undefined) {
      yield* bindMessageTimers(options.timers, mounted.root, options.host);
      yield* scheduleTimers(options.timers, mounted.root, options.timerDeclarations);
    }

    return mounted;
  });
