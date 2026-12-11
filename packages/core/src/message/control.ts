import { Context, Data, type Effect, type Schema } from "effect";
import { Renderer } from "effect/ui";
import type { PendingTimer } from "./timers";
import type { MessageTargetError } from "./target";

/** What dispatching one message to an instance did. */
export type Dispatched = Data.TaggedEnum<{
  Updated: { readonly seq: number };
  Failed: { readonly seq: number };
  Ignored: { readonly reason: "closed" | "waiting" | "frozen" | "unchanged" };
}>;

export const Dispatched = Data.taggedEnum<Dispatched>();

/**
 * What sending a host-side message to a mounted root did.
 *
 * `Closed` means the root already stopped; `Rejected` means the root has no
 * dispatch hook or the message did not fit the component's message schema.
 */
export type RootSend = Data.TaggedEnum<{
  Sent: {};
  Closed: {};
  Rejected: {};
}>;

export const RootSend = Data.taggedEnum<RootSend>();

/** One live instance a DevTools host can dispatch to. */
export interface ControlledInstance {
  readonly instance: number;
  readonly path: string;
  readonly component: string;
  readonly message: Schema.Top;
  readonly dispatch: (message: unknown) => Effect.Effect<Dispatched>;
}

/** A mounted message root a DevTools host can control. */
export interface Controllable {
  readonly session: string;
  readonly path: string;
  readonly instance: (instance: number) => ControlledInstance | undefined;
  /** Freezes live edits and platform interactions. */
  readonly pause?: (() => void) | undefined;
  /** Resumes live edits and platform interactions. */
  readonly resume?: (() => void) | undefined;
  /** Sends a historical state to the platform message. */
  readonly paint?:
    | ((
        state: (path: string) => Renderer.Recorded | undefined,
      ) => Effect.Effect<Renderer.Painted, MessageTargetError>)
    | undefined;
  /** Durable timers waiting on this root, in due order. */
  readonly timers?: (() => ReadonlyArray<PendingTimer>) | undefined;
}

export interface ControllableControls {
  readonly pause?: (() => void) | undefined;
  readonly resume?: (() => void) | undefined;
  readonly paint?:
    | ((
        state: (path: string) => Renderer.Recorded | undefined,
      ) => Effect.Effect<Renderer.Painted, MessageTargetError>)
    | undefined;
  /** Durable timers waiting on this root, in due order. */
  readonly timers?: (() => ReadonlyArray<PendingTimer>) | undefined;
}

/**
 * Projects a mounted root onto the host-neutral control contract through
 * `Renderer.instance`, so no runtime internals leak into Arona.
 */
export const toControllable = (
  root: Renderer.Root<any, any>,
  controls: ControllableControls = {},
): Controllable => {
  return {
    session: root.session,
    path: root.path,
    ...controls,
    instance: (number) => {
      const found = Renderer.instance(root, number);
      if (found === undefined) return undefined;
      return {
        instance: found.instance,
        path: found.path,
        component: found.component,
        message: found.message,
        dispatch: (message) => found.dispatch(message),
      };
    },
  };
};

/** The controller interface a DevTools host registers with. */
export interface ControllablesShape {
  /** Whether a DevTools host is attached and wants control registrations. */
  readonly enabled: boolean;
  readonly register: (root: Controllable) => () => void;
}

const NoopControllables: ControllablesShape = {
  enabled: false,
  register: () => () => {},
};

/**
 * Roots mounted for a host that wants to control them.
 *
 * The reference defaults to a disabled registry, so production pays nothing
 * for the DevTools projection and no caller has to provide the service.
 */
export const Controllables: Context.Reference<ControllablesShape> = Context.Reference(
  "@arona/core/message/Controllables",
  { defaultValue: () => NoopControllables },
);
