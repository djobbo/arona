import { type Component, Renderer } from "@effect/ui";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  type Layer as LayerType,
  Option,
  Schema,
  Scope,
} from "effect";
import {
  BotMessageRoot,
  type MessageRenderOptions,
  type MessageRootClient,
  type RootSession,
} from "./message";
import type { MessageTarget } from "./target";
import { MessageTargetError } from "./target";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "./telemetry";

type AnyComponent = Component.Members<string, any, any, any, any, any, any, any>;

/** The renderer could not be mounted or its first target message failed. */
export class MessageMountError extends Schema.TaggedError<
  MessageMountError,
  { readonly brand: unique symbol }
>()("MessageMountError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface MountBotMessageOptions<Host, Message, Snapshot, Interaction, Props, R = never> {
  readonly component: AnyComponent;
  readonly props: Props;
  readonly host: Host;
  readonly target: MessageTarget<Message, Snapshot>;
  readonly container: unknown;
  /** Renderer, host and application layers for this message. */
  readonly layer: LayerType.Layer<R, any, any>;
  readonly onInteraction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void, unknown>;
  readonly client: MessageRootClient | undefined;
  readonly ref: unknown;
  readonly renderOptions: MessageRenderOptions;
  /** Models from `Root.snapshot` to resume instead of calling `init`. */
  readonly state?: Renderer.State | undefined;
  /** Binds the root to a resumable message session. */
  readonly session?: RootSession | undefined;
}

const HostMetadata = Schema.Struct({ platform: Schema.optional(Schema.String) });
const ComponentMetadata = Schema.Struct({ name: Schema.optional(Schema.String) });

const platformOf = (host: unknown): string =>
  Option.match(Schema.decodeUnknownOption(HostMetadata)(host), {
    onNone: () => "unknown",
    onSome: (metadata) => metadata.platform ?? "unknown",
  });

const componentNameOf = (component: unknown): string =>
  Option.match(Schema.decodeUnknownOption(ComponentMetadata)(component), {
    onNone: () => "unknown",
    onSome: (metadata) => metadata.name ?? "unknown",
  });

/**
 * Shared message lifecycle for node-based bot platforms.
 *
 * It mounts the component tree in a fiber owned by the returned root's Scope,
 * waits for the platform target's first message, and returns an explicitly
 * closable root. Closing the root closes the Scope, which releases the
 * renderer, query cache, target fiber and every Layer built for the message.
 */
export const mountBotMessage = <Host, Message, Snapshot, Interaction, Props, R = never>(
  options: MountBotMessageOptions<Host, Message, Snapshot, Interaction, Props, R>,
): Effect.Effect<
  {
    readonly message: Message;
    readonly root: BotMessageRoot<Host, Message, Snapshot, Interaction>;
  },
  MessageTargetError | MessageMountError,
  R
> =>
  Effect.gen(function* () {
    const { target, host, container, layer, onInteraction, client, ref } = options;
    const platform = platformOf(host);
    const component = componentNameOf(options.component);
    const attributes = {
      "messaging.system": platform,
      "arona.component": component,
    };

    const scope = yield* Scope.make();

    return yield* Effect.gen(function* () {
      const mounted = yield* Deferred.make<Renderer.Root<any, any>, MessageMountError>();

      const program = Effect.gen(function* () {
        const root = yield* withSpan(
          Renderer.mount(options.component, options.props, container, { state: options.state }),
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

      const root = new BotMessageRoot<Host, Message, Snapshot, Interaction>({
        scope,
        host,
        target,
        ref,
        renderOptions: options.renderOptions,
        client,
        interaction: onInteraction,
        snapshot: rendered.snapshot,
        ...(options.session === undefined ? {} : { session: options.session }),
      });
      client?.addRoot?.(root);

      if (options.renderOptions.unmountAfter !== undefined) {
        yield* Effect.forkIn(scope)(
          Effect.sleep(options.renderOptions.unmountAfter).pipe(Effect.andThen(root.close)),
        );
      }

      return { message, root };
    }).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
  });
