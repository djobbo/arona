import {
  CodedErrorFields,
  mountBotMessage,
  paintMessageSnapshot,
  type AnyComponent,
  type MessageMountError,
  type MessageTargetError,
} from "@arona/core";
import { Renderer, type View } from "effect/ui";
import { Effect, Layer, Option, Schema, type Layer as LayerType } from "effect";
import { createCapture, create as createHost, GoogleChatHost } from "../host";
import type { GoogleChatMessageRoot } from "../host/root";
import { makeGoogleChatMessageTarget, MessageTarget } from "../host/target";
import type { GoogleChatMessage, GoogleChatMessagePayload } from "../schema";
import { GoogleChatTransport } from "../transport/transport";
import type {
  GoogleChatActionPayload,
  GoogleChatMessageRef,
  GoogleChatTransportShape,
} from "../transport/types";
import type { MessageRenderOptions } from "../types";

/** The Google Chat renderer could not find a transport. */
export class GoogleChatRenderError extends Schema.TaggedError<
  GoogleChatRenderError,
  { readonly brand: unique symbol }
>()("GoogleChatRenderError", {
  message: Schema.String,
  ...CodedErrorFields,
}) {}

/** Message rendering options plus Layers to use. */
export interface MountMessageOptions<LayerR = never, LayerE = never> extends MessageRenderOptions {
  /** Application layers for the component tree. */
  readonly layer?: LayerType.Layer<never, LayerE, LayerR> | undefined;
  /**
   * A self-contained layer for time travel; paint runs outside the mount and
   * cannot provide application requirements.
   */
  readonly paintLayer?: LayerType.Layer<never, never, never> | undefined;
}

const transportOf = (): Effect.Effect<GoogleChatTransportShape, GoogleChatRenderError> =>
  Effect.gen(function* () {
    const contextual = yield* Effect.serviceOption(GoogleChatTransport);
    const transport = Option.getOrUndefined(contextual);
    return transport === undefined
      ? yield* new GoogleChatRenderError({
          message: "Google Chat rendering requires a GoogleChatTransport layer",
          code: "google-chat/render",
          repair:
            "Provide GoogleChatTransport.layerFrom(FakeGoogleChatTransport) or the HTTP transport.",
        })
      : transport;
  });

/**
 * Mounts an Effect UI component into a Google Chat space or thread and yields
 * the created message once the first Cards v2 render has been sent.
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
  ref: GoogleChatMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
): Effect.Effect<
  { readonly message: GoogleChatMessage; readonly root: GoogleChatMessageRoot },
  GoogleChatRenderError | MessageMountError | MessageTargetError | LayerE,
  LayerR
> =>
  Effect.gen(function* () {
    const transport = yield* transportOf();
    const target = makeGoogleChatMessageTarget(transport, ref, options);
    const host = createHost(target);
    const base = GoogleChatHost.layerFrom(host).pipe(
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
                  ? GoogleChatHost.layerFrom(capture)
                  : Layer.merge(GoogleChatHost.layerFrom(capture), options.paintLayer),
              target,
              session: host.session,
            });

    return yield* mountBotMessage<
      GoogleChatHost,
      GoogleChatMessage,
      GoogleChatMessagePayload,
      GoogleChatActionPayload,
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
          Effect.catchCause((cause) =>
            Effect.logError("Google Chat interaction dispatch failed", cause),
          ),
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
  ref: GoogleChatMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
) => Effect.acquireRelease(mountMessage(ref, component, props, options), ({ root }) => root.close);

/** Renders a component into a Google Chat message and yields the message. */
export const renderMessage = mountMessage;
