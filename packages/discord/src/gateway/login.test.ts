import { deriveMachineTable } from "@arona/core";
import { createEffectActor, createEffectLogic, send, waitFor } from "@xstate/effect";
import { Deferred, Effect, Queue } from "effect";
import { describe, expect, it } from "@effect/vitest";
import type { DiscordUser } from "../model";
import { gatewayError } from "@arona/transport-discord";
import { LoginOutcome, loginMachine, makeLoginMachine } from "./login";

const user: DiscordUser = { id: "1", username: "arona" };

const connectFrom = (attempts: Queue.Queue<Deferred.Deferred<LoginOutcome>>) =>
  createEffectLogic({
    effect: () => Queue.take(attempts).pipe(Effect.flatMap(Deferred.await)),
  });

const connectNever = createEffectLogic<LoginOutcome, never>({ effect: () => Effect.never });

describe("gateway login lifecycle", () => {
  it("allows retry after failure and rejects login after destroy", () => {
    expect(loginMachine.edges).toContainEqual({
      from: "failed",
      event: "login",
      to: "connecting",
    });
    expect(loginMachine.edges.some((edge) => edge.from === "ready" && edge.event === "login")).toBe(
      false,
    );
    expect(
      loginMachine.edges.some((edge) => edge.from === "destroyed" && edge.event === "login"),
    ).toBe(false);
  });

  it("keeps the runtime machine on the declared topology", () => {
    const runtime = makeLoginMachine(connectNever);
    const table = deriveMachineTable({
      initial: "idle",
      states: loginMachine.states,
      events: loginMachine.events,
      terminal: ["destroyed"],
      machine: runtime,
    });

    expect(table.states).toEqual(loginMachine.states);
    for (const edge of table.edges) {
      expect(loginMachine.edges).toContainEqual(edge);
    }
  });
});

describe("@xstate/effect login actor", () => {
  it.effect("moves connecting to ready when the connect actor succeeds", () =>
    Effect.gen(function* () {
      const attempts = yield* Queue.unbounded<Deferred.Deferred<LoginOutcome>>();
      const outcome = yield* Deferred.make<LoginOutcome>();
      const actor = yield* createEffectActor(makeLoginMachine(connectFrom(attempts)));

      yield* Queue.offer(attempts, outcome);
      yield* send(actor, { type: "login" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("connecting"));

      yield* Deferred.succeed(outcome, LoginOutcome.Succeeded({ user }));
      const ready = yield* waitFor(actor, (snapshot) => snapshot.matches("ready"), {
        timeout: "1 second",
      });
      return ready.context.user;
    }).pipe(
      Effect.scoped,
      Effect.tap((readyUser) => Effect.sync(() => expect(readyUser).toEqual(user))),
    ),
  );

  it.effect("retries after a failed attempt", () =>
    Effect.gen(function* () {
      const attempts = yield* Queue.unbounded<Deferred.Deferred<LoginOutcome>>();
      const first = yield* Deferred.make<LoginOutcome>();
      const second = yield* Deferred.make<LoginOutcome>();
      const actor = yield* createEffectActor(makeLoginMachine(connectFrom(attempts)));

      yield* Queue.offer(attempts, first);
      yield* send(actor, { type: "login" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("connecting"));
      yield* Deferred.succeed(
        first,
        LoginOutcome.Failed({ error: gatewayError("first attempt failed") }),
      );
      yield* waitFor(actor, (snapshot) => snapshot.matches("failed"), { timeout: "1 second" });

      yield* Queue.offer(attempts, second);
      yield* send(actor, { type: "login" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("connecting"));
      yield* Deferred.succeed(second, LoginOutcome.Succeeded({ user }));

      const ready = yield* waitFor(actor, (snapshot) => snapshot.matches("ready"), {
        timeout: "1 second",
      });
      return ready.context.user;
    }).pipe(
      Effect.scoped,
      Effect.tap((readyUser) => Effect.sync(() => expect(readyUser).toEqual(user))),
    ),
  );

  it.effect("stops a connecting login when destroyed", () =>
    Effect.gen(function* () {
      const attempts = yield* Queue.unbounded<Deferred.Deferred<LoginOutcome>>();
      const actor = yield* createEffectActor(makeLoginMachine(connectFrom(attempts)));

      yield* send(actor, { type: "login" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("connecting"));
      yield* send(actor, { type: "destroy" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("destroyed"), {
        timeout: "1 second",
      });

      yield* send(actor, { type: "login" });
      return actor.getSnapshot().value;
    }).pipe(
      Effect.scoped,
      Effect.tap((status) => Effect.sync(() => expect(status).toBe("destroyed"))),
    ),
  );
});
