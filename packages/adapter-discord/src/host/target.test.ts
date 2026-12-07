import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { type DiscordMessageTarget, MessageTarget, makeDiscordMessageTarget } from "./target";
import type { MessageSnapshot, WorkerInteractionRef } from "../types";

const snapshot: MessageSnapshot = { components: [], files: [] };
const nextSnapshot: MessageSnapshot = {
  components: [{ type: 10, content: "next" }],
  files: [],
};

const interaction = () => {
  const calls = { replies: 0, edits: 0 };
  const message = {
    id: "message",
    channelId: "channel",
    edit: () =>
      Effect.sync(() => {
        calls.edits++;
        return message;
      }),
    reply: () => Effect.succeed(message),
  };
  const ref = {
    isRepliable: () => true,
    reply: () =>
      Effect.sync(() => {
        calls.replies++;
        return { resource: { message } };
      }),
    editReply: () =>
      Effect.sync(() => {
        calls.edits++;
        return message;
      }),
  } satisfies WorkerInteractionRef;
  return { ref, calls, message };
};

const run = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> => effect;

const withTarget = <A, E>(target: DiscordMessageTarget, effect: Effect.Effect<A, E>) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.forkScoped(target.run);
      return yield* effect;
    }),
  );

describe("DiscordMessageTarget", () => {
  it.effect("closes the target when the layer scope ends", () =>
    Effect.gen(function* () {
      const { ref } = interaction();
      const target = yield* MessageTarget.pipe(Effect.provide(MessageTarget.layer(ref)));
      expect(target.state).toBe("closed");
    }),
  );

  it.effect("edits an ephemeral interaction reply with editReply", () =>
    run(
      Effect.gen(function* () {
        const { ref, calls } = interaction();
        const target = makeDiscordMessageTarget(ref, { ephemeral: true });
        yield* withTarget(
          target,
          Effect.gen(function* () {
            target.queue(snapshot);
            expect(yield* target.ready).toBeDefined();
            yield* target.whenIdle;
            expect(calls.replies).toBe(1);

            target.queue(nextSnapshot);
            yield* target.whenIdle;
            // An ephemeral message cannot be fetched/edited as a channel message.
            expect(calls.edits).toBe(1);
          }),
        );
      }),
    ),
  );

  it.effect("edits a normal interaction reply through the message", () =>
    run(
      Effect.gen(function* () {
        const { ref, calls, message } = interaction();
        const target = makeDiscordMessageTarget(ref);
        yield* withTarget(
          target,
          Effect.gen(function* () {
            target.queue(snapshot);
            yield* target.ready;
            yield* target.whenIdle;
            expect(calls.replies).toBe(1);

            target.queue(nextSnapshot);
            yield* target.whenIdle;
            expect(calls.edits).toBe(1);
            expect(target.message).toBe(message);
          }),
        );
      }),
    ),
  );

  it.effect("does not send the same snapshot twice", () =>
    run(
      Effect.gen(function* () {
        const { ref, calls } = interaction();
        const target = makeDiscordMessageTarget(ref);
        yield* withTarget(
          target,
          Effect.gen(function* () {
            target.queue(snapshot);
            yield* target.ready;
            yield* target.whenIdle;
            target.queue(snapshot);
            yield* target.whenIdle;
            expect(calls.replies).toBe(1);
            expect(calls.edits).toBe(0);
          }),
        );
      }),
    ),
  );
});
