import {
  CodedErrorFields,
  mountBotMessage,
  paintMessageSnapshot,
  type AnyComponent,
} from "@arona/core";
import { Renderer, type View } from "effect/ui";
import { Effect, Layer, Option, Schema, type Layer as LayerType } from "effect";
import { createCapture, create as createHost, SlackHost, SlackHostError } from "../host";
import type { SlackMessageRoot } from "../host/root";
import { makeSlackMessageTarget, MessageTarget } from "../host/target";
import { SlackWebClient } from "../client";
import type {
  MessageRenderOptions,
  SlackBlock,
  SlackInteractionPayload,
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
  ...CodedErrorFields,
}) {}

/** Message rendering options plus Layers to use. */
export interface MountMessageOptions<LayerR = never, LayerE = never> extends MessageRenderOptions {
  /** Application layers for the component tree. */
  readonly layer?: LayerType.Layer<any, LayerE, LayerR> | undefined;
  /**
   * A self-contained layer for time travel; paint runs outside the mount and
   * cannot provide application requirements.
   */
  readonly paintLayer?: LayerType.Layer<any, never, never> | undefined;
}

const webClientOf = (): Effect.Effect<SlackWebClientShape, SlackRenderError> =>
  Effect.gen(function* () {
    const contextual = yield* Effect.serviceOption(SlackWebClient);
    const client = Option.getOrUndefined(contextual);
    return client === undefined
      ? yield* new SlackRenderError({
          message: "Slack rendering requires a SlackWebClient layer",
          code: "slack/render",
          repair: "Provide AronaSlackClient.layer, which supplies SlackWebClient.",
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
  LayerR = never,
  LayerE = never,
>(
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
): Effect.Effect<
  { readonly message: SlackMessage; readonly root: SlackMessageRoot },
  | SlackRenderError
  | import("@arona/core").MessageMountError
  | import("@arona/core").MessageTargetError
  | LayerE,
  LayerR
> =>
  Effect.gen(function* () {
    const client = yield* webClientOf();
    const target = makeSlackMessageTarget(client, ref, options);
    const host = createHost(target, {
      openModal: (request) => {
        const opened = client.views.open({
          trigger_id: request.triggerId,
          view: request.view,
        });
        return opened.pipe(
          Effect.asVoid,
          Effect.mapError(
            (cause) =>
              new SlackHostError({
                operation: "views.open",
                message: "Slack modal could not be opened",
                cause,
                code: "slack/view",
                repair:
                  "Open the modal from a fresh interaction trigger within three seconds and check the views:write scope.",
              }),
          ),
        );
      },
    });
    const base = SlackHost.layerFrom(host).pipe(
      Layer.provideMerge(MessageTarget.layerFrom(target)),
    );
    const layer = options.layer === undefined ? base : Layer.merge(base, options.layer);
    const paint =
      options.layer !== undefined && options.paintLayer === undefined
        ? undefined
        : (state: (path: string) => Renderer.Recorded | undefined) =>
            paintMessageSnapshot({
              component,
              props,
              state,
              capture: createCapture(),
              layerFor: (capture) =>
                options.paintLayer === undefined
                  ? SlackHost.layerFrom(capture)
                  : Layer.merge(SlackHost.layerFrom(capture), options.paintLayer),
              target,
              session: host.session,
            });

    return yield* mountBotMessage<
      SlackHost,
      SlackMessage,
      ReadonlyArray<SlackBlock>,
      SlackInteractionPayload,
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
      onInteraction: (payload) =>
        host.dispatchInteraction(payload).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => Effect.logError("Slack interaction dispatch failed", cause)),
        ),
      renderOptions: options,
      ...(paint === undefined ? {} : { paint }),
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
  LayerR = never,
  LayerE = never,
>(
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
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
  LayerR = never,
  LayerE = never,
>(
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
): Effect.Effect<
  {
    readonly message: SlackMessage;
    readonly root: SlackMessageRoot;
  },
  | SlackRenderError
  | import("@arona/core").MessageMountError
  | import("@arona/core").MessageTargetError
  | LayerE,
  LayerR
> => mountMessage(ref, component, props, options);
