import { Effect } from "effect";
import type { View } from "@effect/ui";
import { nodeWire } from "./serialize";
import {
  mountMessageWith,
  mountSessionMessageWith,
  type MountWireOptions,
  type SessionComponent,
  type SessionMountOptions,
} from "./session-render";
import type { DiscordMessageRoot } from "./root";
import type { InteractionRef } from "./types";

export type { SessionMountOptions };

/** Message rendering options plus Layers for the component tree. */
export interface MountMessageOptions extends MountWireOptions {}

type AnyComponent<
  Name extends string = string,
  Props = any,
  Model = any,
  Msg = any,
  Events = any,
  R = any,
  V extends View.Elements = View.Elements,
> = SessionComponent<Name, Props, Model, Msg, Events, R, V>;

/**
 * Mounts an Effect UI component into a Discord message and resolves with the
 * created message once the first render has been sent.
 */
export const mountMessage = async <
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
  options: MountMessageOptions = {},
): Promise<{ message: import("discord.js").Message; root: DiscordMessageRoot }> =>
  mountMessageWith(options.wire ?? nodeWire, ref, component, props, options);

/**
 * Mounts a message backed by a `MessageSessionStore`.
 *
 * The first mount creates the session, sends the message and stores its
 * initial state. A later process can pass the loaded session plus
 * `resume: message` to rebuild the same tree without calling `init`, then
 * persist the state after each interaction.
 */
export const mountSessionMessage = async <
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
  options: SessionMountOptions,
): Promise<{
  message: import("discord.js").Message;
  root: DiscordMessageRoot;
  session: import("@arona/core").MessageSession;
}> => mountSessionMessageWith(options.wire ?? nodeWire, ref, component, props, options);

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
>(
  ref: InteractionRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: MountMessageOptions = {},
) =>
  Effect.acquireRelease(
    Effect.promise(() => mountMessage(ref, component, props, options)),
    ({ root }) => root.close(),
  );

/** Renders a component into a Discord message and resolves with the message. */
export const renderMessage = async <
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
  options: MountMessageOptions = {},
): Promise<import("discord.js").Message> => {
  const { message } = await mountMessage(ref, component, props, options);
  return message;
};

/** @deprecated Use `mountMessage` when you need the root. */
export const render = mountMessage;
