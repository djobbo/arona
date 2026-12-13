import {
  CodedErrorFields,
  mountPlatformMessage,
  type AnyComponent,
  type MessageMountError,
  type MessageTargetError,
} from "@arona/core";
import type { View } from "effect/ui";
import { Effect, Layer, Option, Schema, type Duration, type Layer as LayerType } from "effect";
import { createCapture, create as createHost, TeamsHost } from "../host";
import type { TeamsMessageRoot } from "../host/root";
import { makeTeamsMessageTarget, MessageTarget } from "../host/target";
import { TeamsTransport, type TeamsTransportShape } from "../transport/transport";
import type { TeamsConversationReference, TeamsInvokePayload } from "../transport/types";
import type { TeamsCardSnapshot, TeamsMessage } from "../types";

/** The Teams renderer could not find a transport. */
export class TeamsRenderError extends Schema.TaggedError<
  TeamsRenderError,
  { readonly brand: unique symbol }
>()("TeamsRenderError", {
  message: Schema.String,
  ...CodedErrorFields,
}) {}

/** Message rendering options plus Layers to use. */
export interface MountMessageOptions<LayerR = never, LayerE = never> {
  /** Application layers for the component tree. */
  readonly layer?: LayerType.Layer<unknown, LayerE, LayerR> | undefined;
  /**
   * A self-contained layer for time travel; paint runs outside the mount and
   * cannot provide application requirements.
   */
  readonly paintLayer?: LayerType.Layer<unknown, never, never> | undefined;
  readonly unmountAfter?: Duration.Input | undefined;
}

const transportOf = (): Effect.Effect<TeamsTransportShape, TeamsRenderError> =>
  Effect.gen(function* () {
    const contextual = yield* Effect.serviceOption(TeamsTransport);
    const transport = Option.getOrUndefined(contextual);
    return transport === undefined
      ? yield* new TeamsRenderError({
          message: "Teams rendering requires a TeamsTransport layer",
          code: "teams/render",
          repair: "Provide FakeTeamsTransport in tests or TeamsTransport HTTP in production.",
        })
      : transport;
  });

/**
 * Mounts an Effect UI component into a Teams conversation and yields the
 * created message once the first Adaptive Card render has been sent.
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
  reference: TeamsConversationReference,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
): Effect.Effect<
  { readonly message: TeamsMessage; readonly root: TeamsMessageRoot },
  TeamsRenderError | MessageMountError | MessageTargetError | LayerE,
  LayerR
> =>
  Effect.gen(function* () {
    const transport = yield* transportOf();
    const target = makeTeamsMessageTarget(transport, reference);
    const host = createHost(target);

    return yield* mountPlatformMessage<
      TeamsHost,
      TeamsMessage,
      TeamsCardSnapshot,
      TeamsInvokePayload,
      Props,
      LayerR,
      LayerE,
      TeamsHost
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      baseLayer: TeamsHost.layerFrom(host).pipe(
        Layer.provideMerge(MessageTarget.layerFrom(target)),
      ),
      layer: options.layer,
      createCapture,
      captureLayer: TeamsHost.layerFrom,
      paintLayer: options.paintLayer,
      paintSession: host.session,
      onInteraction: (payload) =>
        host.dispatchInvoke(payload).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => Effect.logError("Teams invoke dispatch failed", cause)),
        ),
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
  LayerR = never,
  LayerE = never,
>(
  reference: TeamsConversationReference,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
) =>
  Effect.acquireRelease(
    mountMessage(reference, component, props, options),
    ({ root }) => root.close,
  );

/** Renders a component into a Teams message and yields the message. */
export const renderMessage = mountMessage;
