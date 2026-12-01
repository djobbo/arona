import { mountBotMessage, type AnyComponent } from "@arona/core";
import { Renderer, type View } from "effect/ui";
import { Effect, Layer, Option, Schema, type Layer as LayerType } from "effect";
import { createCapture, create as createHost, SlackHost } from "../host";
import type { SlackMessageRoot } from "../host/root";
import { makeSlackMessageTarget, MessageTarget } from "../host/target";
import { SlackWebClient } from "../client";
import type {
  MessageRenderOptions,
  SlackActionPayload,
  SlackBlock,
  SlackMessage,
  SlackMessageRef,
  SlackWebClientShape,
} from "../types";

/** The Slack renderer could not find a Web API client. */
export class SlackRenderError extends Schema.TaggedError<
  SlackRenderError,
  { readonly brand: unique symbol }
>()("SlackRenderError", {
  message: Schema.String,
}) {}

/** Message rendering options plus Layers to use. */
export interface MountMessageOptions extends MessageRenderOptions {
  readonly layer?: LayerType.Layer<any, never, never> | undefined;
}

const webClientOf = (): Effect.Effect<SlackWebClientShape, SlackRenderError> =>
  Effect.gen(function* () {
    const contextual = yield* Effect.serviceOption(SlackWebClient);
    const client = Option.getOrUndefined(contextual);
    return client === undefined
      ? yield* new SlackRenderError({
          message: "Slack rendering requires a SlackWebClient layer",
        })
      : client;
  });

/**
 * Mounts an Effect UI component into a Slack thread and yields the created
 * message once the first Block Kit render has been sent.
 */
export const mountMessage = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions = {},
): Effect.Effect<
  { readonly message: SlackMessage; readonly root: SlackMessageRoot },
  | SlackRenderError
  | import("@arona/core").MessageMountError
  | import("@arona/core").MessageTargetError,
  never
> =>
  Effect.gen(function* () {
    const client = yield* webClientOf();
    const target = makeSlackMessageTarget(client, ref, options);
    const host = createHost(target);
    const base = SlackHost.layerFor(host).pipe(
      Layer.provideMerge(MessageTarget.fromTarget(target)),
    );
    const layer = options.layer === undefined ? base : Layer.merge(base, options.layer);
    const paint = (state: (path: string) => Renderer.Recorded | undefined) =>
      Effect.scoped(
        Effect.gen(function* () {
          const capture = createCapture();
          capture.setSession(host.session);
          yield* Renderer.paint(component, props, capture.container, state).pipe(
            Effect.provide(
              options.layer === undefined
                ? SlackHost.layerFor(capture)
                : Layer.merge(SlackHost.layerFor(capture), options.layer),
            ),
          );
          const snapshot = capture.snapshot(true);
          if (target.paint !== undefined) yield* target.paint(snapshot);
        }),
      );

    return yield* mountBotMessage<
      SlackHost,
      SlackMessage,
      ReadonlyArray<SlackBlock>,
      SlackActionPayload,
      Props
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      layer,
      onInteraction: (payload) =>
        host.dispatchInteraction(payload).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => Effect.logError("Slack interaction dispatch failed", cause)),
        ),
      renderOptions: options,
      paint,
    });
  });

/**
 * Scoped Effect form of `mountMessage`: the message root is closed when the
 * surrounding Scope closes.
 */
export const mountMessageScoped = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions = {},
) => Effect.acquireRelease(mountMessage(ref, component, props, options), ({ root }) => root.close);

/** Renders a component into a Slack message and yields the message. */
export const renderMessage = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions = {},
): Effect.Effect<
  {
    readonly message: SlackMessage;
    readonly root: SlackMessageRoot;
  },
  | SlackRenderError
  | import("@arona/core").MessageMountError
  | import("@arona/core").MessageTargetError
> => mountMessage(ref, component, props, options);
