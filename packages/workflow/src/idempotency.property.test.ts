import { Cause, Effect, Exit, Schema } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import {
  MemoryStore,
  Workflow,
  WorkflowOutcome,
  WorkflowRunStore,
  type WorkflowError,
  type WorkflowRun,
} from "./index";

const InputSchema = Schema.Struct({
  userId: Schema.String,
});
const ContextSchema = Schema.Struct({
  userId: Schema.String,
  one: Schema.optional(Schema.Boolean),
  two: Schema.optional(Schema.Boolean),
  three: Schema.optional(Schema.Boolean),
});
type Context = typeof ContextSchema.Type;

const state = () => ({ one: 0, two: 0, three: 0 });

const flowOf = (calls: ReturnType<typeof state>) =>
  Workflow.define({
    name: "property",
    input: InputSchema,
    context: ContextSchema,
    initial: "one",
    initialize: (input) => ({ ...input }),
    steps: [
      Workflow.task<Context, never>({
        name: "one",
        run: (context: Context) =>
          Effect.sync(() => {
            calls.one += 1;
            return { ...context, one: true };
          }),
      }),
      Workflow.task<Context, never>({
        name: "two",
        run: (context: Context) =>
          Effect.sync(() => {
            calls.two += 1;
            return { ...context, two: true };
          }),
      }),
      Workflow.task<Context, never>({
        name: "three",
        run: (context: Context) =>
          Effect.sync(() => {
            calls.three += 1;
            return { ...context, three: true };
          }),
      }),
    ],
    transitions: [
      Workflow.transition<Context>("one", "two"),
      Workflow.transition<Context>("two", "three"),
    ],
  });

const execute = <A>(effect: Effect.Effect<A, WorkflowError, WorkflowRunStore>): A => {
  const exit = Effect.runSync(Effect.exit(effect.pipe(Effect.provide(MemoryStore.layer()))));
  if (Exit.isFailure(exit)) throw new Error(Cause.pretty(exit.cause));
  return exit.value;
};

const completedRun = (outcome: WorkflowOutcome): WorkflowRun => {
  if (!WorkflowOutcome.$is("Completed")(outcome)) {
    throw new Error("Expected a completed run");
  }
  return outcome.run;
};

const operations = fc.array(fc.constantFrom("advance", "run"), { maxLength: 12 });

describe("workflow idempotency", () => {
  it("runs each step once under any repeated advance/run sequence", () => {
    fc.assert(
      fc.property(operations, (operations) => {
        const calls = state();
        const flow = flowOf(calls);
        const outcome = execute(
          Effect.gen(function* () {
            const started = yield* flow.start({ userId: "u1" });
            for (const operation of operations) {
              if (operation === "advance") yield* flow.advance(started.id);
              else yield* flow.run(started.id);
            }
            return yield* flow.run(started.id);
          }),
        );
        const run = completedRun(outcome);
        expect(calls).toEqual({ one: 1, two: 1, three: 1 });
        expect(run.history.filter((record) => record.status === "succeeded")).toHaveLength(3);
      }),
      { numRuns: 60 },
    );
  });

  it("runs each step once under concurrent drivers", () => {
    fc.assert(
      fc.property(fc.array(fc.constant(null), { maxLength: 5 }), (drivers) => {
        const calls = state();
        const flow = flowOf(calls);
        const outcome = execute(
          Effect.gen(function* () {
            const started = yield* flow.start({ userId: "u1" });
            yield* Effect.forEach(drivers, () => flow.run(started.id), {
              concurrency: "unbounded",
            });
            return yield* flow.run(started.id);
          }),
        );
        const run = completedRun(outcome);
        expect(calls).toEqual({ one: 1, two: 1, three: 1 });
        expect(run.history.filter((record) => record.status === "succeeded")).toHaveLength(3);
      }),
      { numRuns: 25 },
    );
  });
});
