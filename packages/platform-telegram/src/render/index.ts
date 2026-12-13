import {
  mountPlatformMessage,
  type AnyComponent,
  type MessageMountError,
  type MessageTargetError,
} from "@arona/core";
import type { View } from "effect/ui";
import { Effect, Layer, type Layer as LayerType } from "effect";
import { createCapture, create as createHost, TelegramHost } from "../host";
import type { TelegramMessageRoot } from "../host/root";
import { makeTelegramMessageTarget, MessageTarget } from "../host/target";
import { TelegramTransport } from "../transport/transport";
import type { TelegramTransportShape } from "../transport/types";
import type {
  MessageRenderOptions,
  TelegramCallbackQuery,
  TelegramMessage,
  TelegramMessagePayload,
  TelegramMessageRef,
} from "../types";

/** Message rendering options plus Layers to use. */
export interface MountMessageOptions<LayerR = never, LayerE = never> extends MessageRenderOptions {
  /**
   * Application layers for the component tree.
   *
   * Services stay opaque because `effect/ui` erases a component's `R` through
   * `AnyComponent`; the mount provides them at runtime.
   */
  readonly layer?: LayerType.Layer<unknown, LayerE, LayerR> | undefined;
  /**
   * A self-contained layer for time travel; paint runs outside the mount and
   * cannot provide application requirements.
   */
  readonly paintLayer?: LayerType.Layer<unknown, never, never> | undefined;
}

/**
 * Mounts an Effect UI component into a Telegram chat and yields the created
 * message once the first render has been sent.
 *
 * The transport comes from the environment, so the same component tree can be
 * rendered through the Bot API or a fake without changing the component.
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
  ref: TelegramMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
): Effect.Effect<
  { readonly message: TelegramMessage; readonly root: TelegramMessageRoot },
  MessageMountError | MessageTargetError | LayerE,
  LayerR | TelegramTransport
> =>
  Effect.gen(function* () {
    const transport: TelegramTransportShape = yield* TelegramTransport;
    const target = makeTelegramMessageTarget(transport, ref, options);
    const host = createHost(target);

    return yield* mountPlatformMessage<
      TelegramHost,
      TelegramMessage,
      TelegramMessagePayload,
      TelegramCallbackQuery,
      Props,
      LayerR,
      LayerE,
      TelegramHost
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      baseLayer: TelegramHost.layerFrom(host).pipe(
        Layer.provideMerge(MessageTarget.layerFrom(target)),
      ),
      layer: options.layer,
      createCapture,
      captureLayer: TelegramHost.layerFrom,
      paintLayer: options.paintLayer,
      paintSession: host.session,
      onInteraction: (query) =>
        host.dispatchInteraction(query).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logError("Telegram interaction dispatch failed", cause),
          ),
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
  ref: TelegramMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
) => Effect.acquireRelease(mountMessage(ref, component, props, options), ({ root }) => root.close);

/** Renders a component into a Telegram message and yields the message. */
export const renderMessage = mountMessage;
