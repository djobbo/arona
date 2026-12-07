import { Effect } from "effect";
import type { View } from "effect/ui";
import type { AnyComponent, MessageMountError, MessageTargetError } from "@arona/core";
import type { DiscordMessageError } from "../errors";
import type { DiscordMessageRoot } from "../host/root";
import { nodeWire } from "../wire/node";
import {
  mountMessageWith,
  mountSessionMessageWith,
  type MountWireOptions,
  type SessionMountOptions,
} from "./session";
import type { DiscordMessage } from "../model";
import type { InteractionRef } from "../types";

export type { SessionMountOptions };

/** Message rendering options plus Layers for the component tree. */
export type MountMessageOptions<LayerR = never, LayerE = never> = MountWireOptions<LayerR, LayerE>;

/**
 * Mounts an Effect UI component into a Discord message and resolves with the
 * created message once the first render has been sent.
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
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
) => mountMessageWith(nodeWire, ref, component, props, options);

/**
 * Mounts a message backed by a `MessageSessionStore`.
 *
 * The first mount creates the session, sends the message and stores its
 * initial state. A later process can pass the loaded session plus
 * `resume: message` to rebuild the same tree without calling `init`, then
 * persist the state after each interaction.
 */
export const mountSessionMessage = <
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
) => mountSessionMessageWith(nodeWire, ref, component, props, options);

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
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
) => Effect.acquireRelease(mountMessage(ref, component, props, options), ({ root }) => root.close);

/** Renders a component into a Discord message and yields the message and root. */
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
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions<LayerR, LayerE> = {},
): Effect.Effect<
  {
    readonly message: DiscordMessage;
    readonly root: DiscordMessageRoot;
  },
  DiscordMessageError | MessageMountError | MessageTargetError | LayerE,
  LayerR
> => mountMessage(ref, component, props, options);
