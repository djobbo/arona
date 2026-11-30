import { mountBotMessage, type AnyComponent } from "@arona/core";
import type { View } from "@effect/ui";
import { Effect, Layer, Schema, type Layer as LayerType } from "effect";
import { create as createHost, type SlackHost, layerFor as hostLayerFor } from "../host";
import type { SlackMessageRoot } from "../host/root";
import { makeSlackMessageTarget, MessageTarget } from "../host/target";
import type {
  MessageRenderOptions,
  SlackActionPayload,
  SlackBlock,
  SlackMessage,
  SlackMessageRef,
  SlackWebClient,
} from "../types";

/** The Slack renderer could not find a Web API client. */
export class SlackRenderError extends Schema.TaggedError<
  SlackRenderError,
  { readonly brand: unique symbol }
>()("SlackRenderError", {
  message: Schema.String,
}) {}

/** Message rendering options plus the Web API client and Layers to use. */
export interface MountMessageOptions extends MessageRenderOptions {
  /** Defaults to the client attached to an Arona Slack message. */
  readonly client?: SlackWebClient;
  readonly layer?: LayerType.Layer<any, never, never> | undefined;
}

const webClientOf = (
  ref: SlackMessageRef,
  options: MountMessageOptions,
): Effect.Effect<SlackWebClient, SlackRenderError> =>
  Effect.suspend(() => {
    const client = options.client ?? ref.arona?.client.webClient;
    return client === undefined
      ? Effect.fail(
          new SlackRenderError({
            message:
              "Slack messages must be rendered from an AronaSlackClient message or with an explicit client",
          }),
        )
      : Effect.succeed(client);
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
    const client = yield* webClientOf(ref, options);
    const target = makeSlackMessageTarget(client, ref, options);
    const host = createHost(target);
    const base = hostLayerFor(host).pipe(Layer.provideMerge(MessageTarget.fromTarget(target)));
    const layer = options.layer === undefined ? base : Layer.merge(base, options.layer);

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
      client: ref.arona?.client,
      renderOptions: options,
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
  SlackMessage,
  | SlackRenderError
  | import("@arona/core").MessageMountError
  | import("@arona/core").MessageTargetError
> => mountMessage(ref, component, props, options).pipe(Effect.map(({ message }) => message));
