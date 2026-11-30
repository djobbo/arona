import { deriveMachineTable, type StateMachineTable } from "@arona/core";
import { Machine as EffectMachine } from "@typeonce/effect-machine";
import { Data, type Deferred } from "effect";
import type { DiscordUser } from "../model";
import type { GatewayError } from "./connection";

/** The observable phases of one gateway login. */
export type LoginStatus = "idle" | "connecting" | "ready" | "failed" | "destroyed";

/** Events that move the login lifecycle. */
export type LoginEvent = "login" | "gatewayReady" | "gatewayFailed" | "destroy";

const LoginEvents = EffectMachine.events({
  login: {},
  gatewayReady: {},
  gatewayFailed: {},
  destroy: {},
});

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
export const loginModel = EffectMachine.make({
  id: "arona/discord-gateway-login",
  root: EffectMachine.state({
    states: {
      idle: {},
      connecting: {},
      ready: {},
      failed: {},
      destroyed: {},
    },
  }),
  events: LoginEvents,
}).handle({
  initial: { target: "idle" },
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
  definitions: EffectMachine.transitionDefinitions(loginModel),
});

/**
 * The runtime value of the machine. Deferred and user values stay beside the
 * phase so the statechart itself remains serialisable and pure.
 */
export type LoginState = Data.TaggedEnum<{
  idle: {};
  connecting: { readonly deferred: Deferred.Deferred<DiscordUser, GatewayError> };
  ready: { readonly user: DiscordUser };
  failed: { readonly error: GatewayError };
  destroyed: {};
}>;

export const LoginState = Data.taggedEnum<LoginState>();

/** The machine phase of a runtime login value. */
export const loginStatus = LoginState.$match({
  idle: () => "idle" as const,
  connecting: () => "connecting" as const,
  ready: () => "ready" as const,
  failed: () => "failed" as const,
  destroyed: () => "destroyed" as const,
});
