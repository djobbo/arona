import { Renderer } from "effect/ui";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Option,
  type Layer as LayerType,
  Schema,
  Scope,
} from "effect";
import { Controllables, toControllable } from "./control";
import {
  BotMessageRoot,
  MessageRootClient,
  type MessageRenderOptions,
  type RootSession,
} from "./index";
import type { BotMessageTarget, MessageTarget } from "./target";
import { MessageTargetError } from "./target";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "../telemetry";
import type { AnyComponent } from "../component";
import type { HostSession } from "../host";

/** The renderer could not be mounted or its first target message failed. */
export class MessageMountError extends Schema.TaggedError<
  MessageMountError,
  { readonly brand: unique symbol }
>()("MessageMountError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * A platform host that can render one frozen tree into a snapshot without
 * sending it. Discord and Slack both expose this shape.
 */
export interface SnapshotCapture<Snapshot> {
  readonly container: unknown;
  setSession(session: HostSession | null): void;
  snapshot(inert?: boolean): Snapshot;
}

export interface PaintMessageOptions<Message, Snapshot, Capture extends SnapshotCapture<Snapshot>> {
  readonly component: AnyComponent;
  readonly props: unknown;
  readonly state: (path: string) => Renderer.Recorded | undefined;
  readonly capture: Capture;
  /** Builds the layer around the capture host, not the live host. */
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
 * `target.paint`.
 */
export const paintMessageSnapshot = <Message, Snapshot, Capture extends SnapshotCapture<Snapshot>>(
  options: PaintMessageOptions<Message, Snapshot, Capture>,
): Effect.Effect<unknown, MessageTargetError> =>
  Effect.scoped(
    Effect.gen(function* () {
      if (options.session !== undefined) options.capture.setSession(options.session);
      yield* Renderer.paint(
        options.component as never,
        options.props as never,
        options.capture.container,
        options.state,
      ).pipe(Effect.provide(options.layerFor(options.capture)));
      const snapshot = options.capture.snapshot(true);
      return options.target.paint === undefined ? undefined : yield* options.target.paint(snapshot);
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
  /** Renderer, host and application layers for this message. */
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
  /** Sends a historical state to the platform message for time travel. */
  readonly paint?:
    | ((
        state: (path: string) => Renderer.Recorded | undefined,
      ) => Effect.Effect<unknown, MessageTargetError>)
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
  typeof value === "object" &&
  value !== null &&
  "setSession" in value &&
  typeof (value as { setSession?: unknown }).setSession === "function";

const textField = (value: unknown, field: string): string | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const found = Object.getOwnPropertyDescriptor(value, field)?.value;
  return typeof found === "string" && found.length > 0 ? found : undefined;
};

const platformOf = (host: unknown): string => textField(host, "platform") ?? "unknown";

const componentNameOf = (component: unknown): string => textField(component, "name") ?? "unknown";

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
    const contextualControllables = yield* Effect.serviceOption(Controllables);
    const controllables = Option.getOrUndefined(contextualControllables);
    if (options.session !== undefined && isSessionBindable(host)) {
      host.setSession(options.session);
    }

    const scope = yield* Scope.make();

    return yield* Effect.gen(function* () {
      const mounted = yield* Deferred.make<Renderer.Root<any, any>, MessageMountError>();

      const program = Effect.gen(function* () {
        const root = yield* withSpan(
          // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- effect/ui erases the component's service type through AnyComponent; the supplied layer provides it here, and the caller supplies the concrete props.
          Renderer.mount(options.component, options.props as never, container, {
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
        snapshot: rendered.snapshot,
        refresh: () => {
          (host as { commit?: () => void }).commit?.();
        },
        ...(options.session === undefined ? {} : { session: options.session }),
      });

      const unregister = controllables?.register(
        toControllable(rendered, {
          pause: () => root.pause(),
          resume: () => root.resume(),
          paint: options.paint,
        }),
      );
      if (unregister !== undefined) {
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
