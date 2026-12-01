import { Context, type Effect, type Schema } from "effect";
import type { Renderer } from "effect/ui";
import type { MessageTargetError } from "./target";

/** What dispatching one message to an instance did. */
export type Dispatched =
  | { readonly _tag: "Updated"; readonly seq: number }
  | { readonly _tag: "Failed"; readonly seq: number }
  | {
      readonly _tag: "Ignored";
      readonly reason: "closed" | "waiting" | "frozen" | "unchanged";
    };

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
      ) => Effect.Effect<unknown, MessageTargetError>)
    | undefined;
}

export interface ControllableControls {
  readonly pause?: (() => void) | undefined;
  readonly resume?: (() => void) | undefined;
  readonly paint?:
    | ((
        state: (path: string) => Renderer.Recorded | undefined,
      ) => Effect.Effect<unknown, MessageTargetError>)
    | undefined;
}

interface InternalInstance {
  readonly path: string;
  readonly component: {
    readonly definition: {
      readonly name: string;
      readonly message: Schema.Top;
    };
  };
}

interface InternalRoot {
  readonly find: (instance: number) => InternalInstance | undefined;
  readonly numberOf: (instance: InternalInstance) => number | undefined;
  readonly dispatch: (instance: InternalInstance, message: unknown) => Effect.Effect<Dispatched>;
}

/**
 * Projects a mounted root onto the host-neutral control contract.
 *
 * The public `Renderer.Root` exposes `session`, `path` and `send`; the
 * per-instance `find`, `numberOf` and `dispatch` used by host controllers are
 * runtime internals, so this boundary casts once and keeps the rest typed.
 */
export const toControllable = (
  root: Renderer.Root<any, any>,
  controls: ControllableControls = {},
): Controllable => {
  const internal = root as unknown as InternalRoot;
  return {
    session: root.session,
    path: root.path,
    ...controls,
    instance: (number) => {
      const found = internal.find(number);
      if (found === undefined) return undefined;
      return {
        instance: internal.numberOf(found) ?? number,
        path: found.path,
        component: found.component.definition.name,
        message: found.component.definition.message,
        dispatch: (message) => internal.dispatch(found, message),
      };
    },
  };
};

/** The controller interface a DevTools host registers with. */
export interface ControllablesShape {
  readonly register: (root: Controllable) => () => void;
}

/** Roots mounted for a host that wants to control them. */
export class Controllables extends Context.Service<Controllables, ControllablesShape>()(
  "@arona/core/Controllables",
) {}
