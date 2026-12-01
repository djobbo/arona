import type { View } from "effect/ui";
import type { AnyComponent } from "@arona/core";
import {
  mountMessageWith,
  mountSessionMessageWith,
  type MountWireOptions,
  type SessionMountOptions,
} from "./session";
import type { InteractionRef } from "../types";
import { jsonWire } from "../wire/json";

/** Worker rendering options: plain JSON Components V2. */
export type MountJsonMessageOptions<LayerR = never, LayerE = never> = MountWireOptions<
  LayerR,
  LayerE
>;

/** Worker session options: a JSON wire plus persisted session state. */
export type WorkerSessionMountOptions<LayerR = never, LayerE = never> = SessionMountOptions<
  LayerR,
  LayerE
>;

/** Worker form of `mountMessage`: plain JSON Components V2, no Resvg. */
export const mountJsonMessage = <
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
  options: MountJsonMessageOptions<LayerR, LayerE> = {},
) => mountMessageWith(jsonWire, ref, component, props, options);

/** Worker form of `mountSessionMessage`. */
export const mountJsonSessionMessage = <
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
  options: WorkerSessionMountOptions<LayerR, LayerE>,
) => mountSessionMessageWith(jsonWire, ref, component, props, options);
