import type { View } from "@effect/ui";
import {
  mountMessageWith,
  mountSessionMessageWith,
  type MountWireOptions,
  type SessionComponent,
  type SessionMountOptions,
} from "./session-render";
import type { DiscordMessageRoot } from "./root";
import type { InteractionRef } from "./types";
import type { DiscordWire } from "./wire";
import { jsonWire } from "./wire-json";

/** Worker rendering options: plain JSON Components V2. */
export interface MountJsonMessageOptions extends MountWireOptions {}

/** Worker session options: a JSON wire plus persisted session state. */
export interface WorkerSessionMountOptions extends SessionMountOptions {
  readonly wire?: DiscordWire | undefined;
}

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
  component: SessionComponent<Name, Props, Model, Msg, Events, R, V>,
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
  component: SessionComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: WorkerSessionMountOptions,
): ReturnType<typeof mountSessionMessageWith> =>
  mountSessionMessageWith(options.wire ?? jsonWire, ref, component, props, options);

/** The Worker message root type, kept for parity with the gateway export. */
export type WorkerMessageRoot = DiscordMessageRoot;
