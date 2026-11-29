import type { MessageSession } from "@arona/core";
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

/** Worker rendering options: plain JSON Components V2, no discord.js builders. */
export interface MountJsonMessageOptions extends MountWireOptions {}

/** Worker session options: a JSON wire plus persisted session state. */
export interface WorkerSessionMountOptions extends SessionMountOptions {
  readonly wire?: DiscordWire | undefined;
}

/** Worker form of `mountMessage`: plain JSON Components V2, no Resvg. */
export const mountJsonMessage = async <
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
): Promise<{ message: import("discord.js").Message; root: DiscordMessageRoot }> =>
  mountMessageWith(options.wire ?? jsonWire, ref, component, props, options);

/** Worker form of `mountSessionMessage`. */
export const mountJsonSessionMessage = async <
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
): Promise<{
  message: import("discord.js").Message;
  root: DiscordMessageRoot;
  session: MessageSession;
}> => mountSessionMessageWith(options.wire ?? jsonWire, ref, component, props, options);
