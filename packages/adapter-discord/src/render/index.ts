import { Effect } from "effect";
import type { View } from "effect/ui";
import type { AnyComponent } from "@arona/core";
import { nodeWire } from "../wire/node";
import {
  mountMessageOn,
  mountSessionMessageOn,
  type MountWireOptions,
  type SessionMountOptions,
} from "./session";
import type { InteractionRef } from "../types";

export type { SessionMountOptions };

/** Message rendering options plus Layers for the component tree. */
export type MountMessageOptions<LayerR = never, LayerE = never> = MountWireOptions<LayerR, LayerE>;

/**
 * Mounts an Effect UI component into a Discord message and resolves with the
 * created message once the first render has been sent.
 */
export const mountMessage = mountMessageOn(nodeWire);

/**
 * Mounts a message backed by a `MessageSessionStore`.
 *
 * The first mount creates the session, sends the message and stores its
 * initial state. A later process can pass the loaded session plus
 * `resume: message` to rebuild the same tree without calling `init`, then
 * persist the state after each interaction.
 */
export const mountSessionMessage = mountSessionMessageOn(nodeWire);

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
export const renderMessage = mountMessage;
