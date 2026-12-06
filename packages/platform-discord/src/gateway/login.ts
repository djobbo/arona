import { deriveMachineTable, type StateMachineTable } from "@arona/core";
import { setupEffect, type EffectActorLogic } from "@xstate/effect";
import { Data, Match } from "effect";
import { createMachine, types } from "xstate";
import type { DiscordUser } from "../model";
import type { GatewayError } from "./connection";

/** The observable phases of one gateway login. */
export type LoginStatus = "idle" | "connecting" | "ready" | "failed" | "destroyed";

/** Events that move the login lifecycle. */
export type LoginEvent = "login" | "gatewayReady" | "gatewayFailed" | "destroy";

/** The terminal result one gateway connection attempt hands back. */
export type LoginOutcome = Data.TaggedEnum<{
  Succeeded: { readonly user: DiscordUser };
  Failed: { readonly error: GatewayError };
}>;

export const LoginOutcome = Data.taggedEnum<LoginOutcome>();

/** Values the machine carries beside its phase. */
export interface LoginContext {
  readonly user: DiscordUser | undefined;
  readonly error: GatewayError | undefined;
}

const initialContext = (): LoginContext => ({ user: undefined, error: undefined });

/** The Effect actor a login machine invokes while connecting. */
export type LoginConnectLogic = EffectActorLogic<LoginOutcome, never, undefined, never>;

/**
 * The login protocol is explicit so a retry after a failed connection, a login
 * after destroy, and two concurrent logins cannot each invent their own rules.
 *
 * ```
 *   idle ──login──▶ connecting ──gatewayReady──▶ ready
 *     ▲                 │                          │
 *     │                 └──gatewayFailed──▶ failed │
 *     │                                    │       │
 *     └────────────────login───────────────┘       │
 *   any ───────────────────────destroy─────────────▶ destroyed
 * ```
 */
export const loginModel = createMachine({
  id: "arona/discord-gateway-login",
  initial: "idle",
  states: {
    idle: {
      on: {
        login: { target: "connecting" },
        destroy: { target: "destroyed" },
      },
    },
    connecting: {
      on: {
        gatewayReady: { target: "ready" },
        gatewayFailed: { target: "failed" },
        destroy: { target: "destroyed" },
      },
    },
    ready: {
      on: {
        destroy: { target: "destroyed" },
      },
    },
    failed: {
      on: {
        login: { target: "connecting" },
        destroy: { target: "destroyed" },
      },
    },
    destroyed: {},
  },
});

export const loginMachine: StateMachineTable<LoginStatus, LoginEvent> = deriveMachineTable({
  initial: "idle",
  states: ["idle", "connecting", "ready", "failed", "destroyed"],
  events: ["login", "gatewayReady", "gatewayFailed", "destroy"],
  terminal: ["destroyed"],
  machine: loginModel,
});

/**
 * The runtime machine hosted by `@xstate/effect`. Its `connecting` state
 * invokes a supplied Effect actor; the actor's outcome moves the machine to
 * `ready` or `failed`. The topology matches `loginMachine`.
 */
export const makeLoginMachine = (connect: LoginConnectLogic) =>
  setupEffect({
    actors: { connect },
    schemas: { context: types<LoginContext>() },
  }).createMachine({
    id: "arona/discord-gateway-login",
    context: initialContext,
    initial: "idle",
    states: {
      idle: {
        on: {
          login: { target: "connecting" },
          destroy: { target: "destroyed" },
        },
      },
      connecting: {
        invoke: {
          src: "connect",
          onDone: ({ context, event }) =>
            Match.value(event.output).pipe(
              Match.tag("Succeeded", (output) => ({
                target: "ready",
                context: { ...context, user: output.user, error: undefined },
              })),
              Match.tag("Failed", (output) => ({
                target: "failed",
                context: { ...context, user: undefined, error: output.error },
              })),
              Match.exhaustive,
            ),
        },
        on: {
          destroy: { target: "destroyed" },
        },
      },
      ready: {
        on: {
          destroy: { target: "destroyed" },
        },
      },
      failed: {
        on: {
          login: { target: "connecting" },
          destroy: { target: "destroyed" },
        },
      },
      destroyed: {},
    },
  });
