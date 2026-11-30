import type { View } from "@effect/ui";
import type { AnyComponent } from "@arona/core";
import {
  mountMessageWith,
  mountSessionMessageWith,
  type MountWireOptions,
  type SessionMountOptions,
} from "./session-render";
import type { InteractionRef } from "./types";
import { jsonWire } from "./wire-json";

/** Worker rendering options: plain JSON Components V2. */
export type MountJsonMessageOptions = MountWireOptions;

/** Worker session options: a JSON wire plus persisted session state. */
export type WorkerSessionMountOptions = SessionMountOptions;

/** Worker form of `mountMessage`: plain JSON Components V2, no Resvg. */
export const mountJsonMessage = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountJsonMessageOptions = {},
): ReturnType<typeof mountMessageWith> =>
  mountMessageWith(options.wire ?? jsonWire, ref, component, props, options);

/** Worker form of `mountSessionMessage`. */
export const mountJsonSessionMessage = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
>(
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: WorkerSessionMountOptions,
): ReturnType<typeof mountSessionMessageWith> =>
  mountSessionMessageWith(options.wire ?? jsonWire, ref, component, props, options);
