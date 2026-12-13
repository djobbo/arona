import { Cause, Duration, Effect, Exit, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  MemoryStore,
  StepPhase,
  Workflow,
  WorkflowDefinitionError,
  WorkflowOutcome,
  WorkflowRunStore,
  WorkflowStateError,
  command,
  parseInteraction,
  stepFailed,
  view,
  type RunStatus,
  type StepContext,
  type WorkflowRun,
} from "./index";

const ContextSchema = Schema.Struct({
  userId: Schema.String,
  email: Schema.String,
  account: Schema.optional(Schema.String),
  approved: Schema.optional(Schema.Boolean),
  note: Schema.optional(Schema.String),
  provisioned: Schema.optional(Schema.Boolean),
  greeted: Schema.optional(Schema.Boolean),
});
type Context = typeof ContextSchema.Type;

const InputSchema = Schema.Struct({
  userId: Schema.String,
  email: Schema.String,
});

interface Counts {
  create: number;
  provisioning: number;
  compensation: number;
  compensationOrder: Array<string>;
  notifications: number;
}

const counts = (): Counts => ({
  create: 0,
  provisioning: 0,
  compensation: 0,
  compensationOrder: [],
  notifications: 0,
});

const completed = (outcome: WorkflowOutcome): WorkflowRun => {
  if (!WorkflowOutcome.$is("Completed")(outcome)) {
    throw new Error("Expected a completed run");
  }
  return outcome.run;
};

const failed = (outcome: WorkflowOutcome): WorkflowRun => {
  if (!WorkflowOutcome.$is("Failed")(outcome)) {
    throw new Error("Expected a failed run");
  }
  return outcome.run;
};

const contextOf = (run: WorkflowRun): Context =>
  Schema.decodeUnknownSync(ContextSchema)(run.context);

const onboarding = (state: Counts, name = "onboarding", definitionVersion = 1) =>
  Workflow.define({
    name,
    definitionVersion,
    input: InputSchema,
    context: ContextSchema,
    initial: "create",
    initialize: (input) => ({ ...input }),
    steps: [
      Workflow.task<Context, never>({
        name: "create",
        run: (context: Context, info: StepContext) =>
          Effect.sync(() => {
            state.create += 1;
            return {
              ...context,
              account: `acct-${context.userId}-${info.attempt}`,
            };
          }),
        compensate: (_context: Context) =>
          Effect.sync(() => {
            state.compensation += 1;
            state.compensationOrder.push("create");
          }),
      }),
      Workflow.task<Context, never>({
        name: "notify",
        run: (context: Context) =>
          Effect.sync(() => {
            state.notifications += 1;
            return { ...context, greeted: true };
          }),
        compensate: () =>
          Effect.sync(() => {
            state.compensation += 1;
            state.compensationOrder.push("notify");
          }),
      }),
    ],
    transitions: [Workflow.transition<Context>("create", "notify")],
  });

const approval = (state: Counts) =>
  Workflow.define({
    name: "approval",
    input: InputSchema,
    context: ContextSchema,
    initial: "create",
    initialize: (input) => ({ ...input }),
    steps: [
      Workflow.task<Context, never>({
        name: "create",
        run: (context: Context) =>
          Effect.sync(() => {
            state.create += 1;
            return { ...context, account: `acct-${context.userId}` };
          }),
        compensate: () =>
          Effect.sync(() => {
            state.compensation += 1;
          }),
      }),
      Workflow.human<
        Context,
        { readonly action: "approve" | "reject"; readonly note?: string | undefined },
        never
      >({
        name: "approve",
        view: (context: Context) =>
          view({
            title: "Approve onboarding",
            body: `Approve ${context.email}?`,
            fields: [{ label: "Account", value: context.account ?? "pending" }],
            actions: [
              { id: "approve", label: "Approve", style: "primary" },
              { id: "reject", label: "Reject", style: "danger" },
            ],
          }),
        response: Schema.Struct({
          action: Schema.Literals(["approve", "reject"]),
          note: Schema.optional(Schema.String),
        }),
        timeout: Duration.millis(5),
        apply: (
          context: Context,
          answer: { readonly action: "approve" | "reject"; readonly note?: string | undefined },
        ) =>
          Effect.succeed({
            ...context,
            approved: answer.action === "approve",
            ...(answer.note === undefined ? {} : { note: answer.note }),
          }),
      }),
    ],
    transitions: [Workflow.transition<Context>("create", "approve")],
  });

describe("workflow engine", () => {
  it.effect("runs a happy path and returns the final context", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = onboarding(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      expect(started.status).toBe("running");
      const outcome = yield* flow.run(started.id);
      const run = completed(outcome);
      expect(run.status).toBe("completed");
      expect(state.create).toBe(1);
      expect(state.notifications).toBe(1);
      expect(contextOf(run).account).toBe("acct-u1-1");
      expect(contextOf(run).greeted).toBe(true);
      expect(run.history.map((record) => record.status)).toEqual(["succeeded", "succeeded"]);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("retries a transient step failure", () =>
    Effect.gen(function* () {
      const state = counts();
      let attempts = 0;
      const flow = Workflow.define({
        name: "retry",
        input: InputSchema,
        context: ContextSchema,
        initial: "create",
        initialize: (input) => ({ ...input }),
        steps: [
          Workflow.task<Context, never>({
            name: "create",
            retry: { attempts: 3 },
            run: (context: Context) =>
              Effect.gen(function* () {
                attempts += 1;
                state.create += 1;
                if (attempts < 3) return yield* stepFailed("transient");
                return { ...context, account: "acct-retry" };
              }),
          }),
        ],
        transitions: [],
      });

      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const run = completed(yield* flow.run(started.id));
      expect(attempts).toBe(3);
      expect(state.create).toBe(3);
      expect(contextOf(run).account).toBe("acct-retry");
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.live("fails a step that exceeds its timeout", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = Workflow.define({
        name: "slow",
        input: InputSchema,
        context: ContextSchema,
        initial: "create",
        initialize: (input) => ({ ...input }),
        steps: [
          Workflow.task<Context, never>({
            name: "create",
            timeout: Duration.millis(10),
            run: (context: Context) =>
              Effect.sleep(Duration.seconds(5)).pipe(Effect.as({ ...context, account: "never" })),
          }),
        ],
        transitions: [],
      });

      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const outcome = yield* flow.run(started.id);
      const run = failed(outcome);
      expect(run.status).toBe("failed");
      expect(run.failure).toContain("timed out");
      expect(state.create).toBe(0);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("executes a duplicate step only once", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = onboarding(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const first = yield* flow.advance(started.id);
      expect(WorkflowOutcome.$is("Running")(first)).toBe(true);
      expect(state.create).toBe(1);
      const duplicate = yield* flow.advance(started.id);
      expect(WorkflowOutcome.$is("Completed")(duplicate)).toBe(true);
      expect(state.create).toBe(1);
      expect(state.notifications).toBe(1);
      const again = yield* flow.advance(started.id);
      expect(WorkflowOutcome.$is("Completed")(again)).toBe(true);
      expect(state.create).toBe(1);
      expect(state.notifications).toBe(1);
      const run = completed(yield* flow.run(started.id));
      expect(run.status).toBe("completed");
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("applies a human interaction once and rejects a duplicate submit", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = approval(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const waiting = yield* flow.run(started.id);
      if (!WorkflowOutcome.$is("Waiting")(waiting)) throw new Error("Expected Waiting");
      expect(waiting.view.actions.map((action) => action.id)).toEqual(["approve", "reject"]);

      const applied = yield* flow.submit(started.id, {
        action: "approve",
        fields: { note: "looks good" },
      });
      const run = completed(applied);
      expect(contextOf(run).approved).toBe(true);
      expect(contextOf(run).note).toBe("looks good");

      const duplicate = yield* Effect.exit(flow.submit(started.id, { action: "reject" }));
      expect(Exit.isFailure(duplicate)).toBe(true);
      if (Exit.isFailure(duplicate)) {
        const error = Option.getOrUndefined(Cause.findErrorOption(duplicate.cause));
        expect(error).toBeInstanceOf(WorkflowStateError);
      }
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("resumes a waiting run from a fresh process", () =>
    Effect.gen(function* () {
      const state = counts();
      const first = approval(state);
      const started = yield* first.start({ userId: "u1", email: "a@example.com" });
      const waiting = yield* first.run(started.id);
      expect(WorkflowOutcome.$is("Waiting")(waiting)).toBe(true);

      const second = approval(state);
      const run = completed(yield* second.submit(started.id, { action: "approve" }));
      expect(run.status).toBe("completed");
      expect(contextOf(run).approved).toBe(true);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("reclaims a stale running step after a restart", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = onboarding(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const store = yield* WorkflowRunStore;
      yield* store.update(started.id, started.version, (current) => ({
        ...current,
        status: "running",
        current: {
          name: "create",
          attempt: 1,
          phase: "running",
          startedAt: 1,
        },
      }));

      const run = completed(yield* flow.run(started.id));
      expect(state.create).toBe(1);
      expect(run.current).toBeUndefined();
      expect(run.history.map((record) => record.attempt)).toEqual([2, 1]);
      expect(run.history.map((record) => record.status)).toEqual(["succeeded", "succeeded"]);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("cancels a waiting run and compensates completed steps", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = approval(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      yield* flow.run(started.id);
      const cancelled = yield* flow.cancel(started.id);
      if (!WorkflowOutcome.$is("Cancelled")(cancelled)) throw new Error("Expected Cancelled");
      expect(cancelled.run.status).toBe("cancelled");
      expect(state.compensation).toBe(1);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("compensates completed steps in reverse when a later step fails", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = Workflow.define({
        name: "ticket",
        input: InputSchema,
        context: ContextSchema,
        initial: "create",
        initialize: (input) => ({ ...input }),
        steps: [
          Workflow.task<Context, never>({
            name: "create",
            run: (context: Context) => Effect.succeed({ ...context, account: "acct-1" }),
            compensate: () =>
              Effect.sync(() => {
                state.compensation += 1;
                state.compensationOrder.push("create");
              }),
          }),
          Workflow.task<Context, never>({
            name: "notify",
            run: (context: Context) => Effect.succeed({ ...context, greeted: true }),
            compensate: () =>
              Effect.sync(() => {
                state.compensation += 1;
                state.compensationOrder.push("notify");
              }),
          }),
          Workflow.task<Context, never>({
            name: "provision",
            run: () => Effect.fail(stepFailed("provisioning unavailable", { retryable: false })),
            compensate: () =>
              Effect.sync(() => {
                state.compensation += 1;
                state.compensationOrder.push("provision");
              }),
          }),
        ],
        transitions: [
          Workflow.transition<Context>("create", "notify"),
          Workflow.transition<Context>("notify", "provision"),
        ],
      });

      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const run = failed(yield* flow.run(started.id));
      expect(run.failure).toContain("provisioning unavailable");
      expect(state.compensationOrder).toEqual(["notify", "create"]);
      expect(state.compensation).toBe(2);
      expect(run.history.some((record) => record.status === "compensated")).toBe(true);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("takes the first transition whose guard matches", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = Workflow.define({
        name: "guards",
        input: InputSchema,
        context: ContextSchema,
        initial: "create",
        initialize: (input) => ({ ...input }),
        steps: [
          Workflow.task<Context, never>({
            name: "create",
            run: (context: Context) =>
              Effect.succeed({ ...context, account: "acct-1", approved: false }),
          }),
          Workflow.task<Context, never>({
            name: "notify",
            run: (context: Context) =>
              Effect.sync(() => {
                state.notifications += 1;
                return { ...context, greeted: true };
              }),
          }),
          Workflow.task<Context, never>({
            name: "rejected",
            run: (context: Context) => Effect.succeed({ ...context, note: "rejected" }),
          }),
        ],
        transitions: [
          Workflow.transition<Context>("create", "notify", (context) => context.approved === true),
          Workflow.transition<Context>(
            "create",
            "rejected",
            (context) => context.approved === false,
          ),
        ],
      });

      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const run = completed(yield* flow.run(started.id));
      expect(state.notifications).toBe(0);
      expect(contextOf(run).note).toBe("rejected");
      expect(run.history.map((record) => record.name)).toEqual(["create", "rejected"]);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.live("expires a human step from a timeout sweep and compensates", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = approval(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const waiting = yield* flow.run(started.id);
      if (!WorkflowOutcome.$is("Waiting")(waiting)) throw new Error("Expected Waiting");

      yield* Effect.sleep(Duration.millis(20));
      const handed = yield* flow.handoff(started.id, { owner: "on-call" });
      expect(handed.owner).toBe("on-call");
      const report = yield* flow.sweep(Date.now() + Duration.toMillis(Duration.minutes(1)));
      expect(report.expired).toBe(1);
      const after = yield* Effect.exit(flow.view(started.id));
      expect(Exit.isFailure(after)).toBe(true);
      expect(state.compensation).toBe(1);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("runs two advances concurrently without running a step twice", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = onboarding(state);
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const outcomes = yield* Effect.all([flow.run(started.id), flow.run(started.id)], {
        concurrency: 2,
      });
      const run = completed(yield* flow.run(started.id));
      expect(run.status).toBe("completed");
      expect(state.create).toBe(1);
      expect(state.notifications).toBe(1);
      expect(outcomes.length).toBe(2);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("starts and resumes through the Arona interaction surface", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = approval(state);
      const surface = command(flow);
      const started = yield* surface.start({ userId: "u1", email: "a@example.com" });
      const waiting = yield* flow.run(started.run.id);
      const waitingMessage = yield* surface.render(waiting);
      expect(waitingMessage.actions.length).toBe(2);
      const button = waitingMessage.actions[0];
      expect(button).toBeDefined();
      const interaction = Option.getOrUndefined(parseInteraction(button?.customId ?? ""));
      expect(interaction).toBeDefined();
      if (interaction === undefined) return;
      expect(interaction.runId).toBe(started.run.id);
      const outcome = yield* surface.resume({
        ...interaction,
        fields: { note: "approved in chat" },
      });
      const run = completed(outcome);
      expect(contextOf(run).approved).toBe(true);
      const message = yield* surface.render(outcome);
      expect(message.status).toBe("completed");

      const stale = yield* Effect.exit(surface.resume({ ...interaction, action: "reject" }));
      expect(Exit.isFailure(stale)).toBe(true);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("reports a definition error instead of starting an invalid workflow", () =>
    Effect.gen(function* () {
      const flow = Workflow.define({
        name: "broken",
        input: InputSchema,
        context: ContextSchema,
        initial: "missing",
        initialize: (input) => ({ ...input }),
        steps: [
          Workflow.task<Context, never>({
            name: "create",
            run: (context: Context) => Effect.succeed(context),
          }),
        ],
        transitions: [],
      });
      expect(flow.issues).toContain('Initial step "missing" does not exist');
      const result = yield* Effect.exit(flow.start({ userId: "u1", email: "a@example.com" }));
      expect(Exit.isFailure(result)).toBe(true);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("refuses to advance a run owned by another definition", () =>
    Effect.gen(function* () {
      const state = counts();
      const alpha = onboarding(state);
      const beta = onboarding(state, "onboarding-beta");
      const started = yield* alpha.start({ userId: "u1", email: "a@example.com" });

      const result = yield* Effect.exit(beta.run(started.id));
      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) {
        const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
        expect(error).toBeInstanceOf(WorkflowDefinitionError);
      }
      expect(state.create).toBe(0);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("refuses to execute a run from another definition version", () =>
    Effect.gen(function* () {
      const state = counts();
      const first = onboarding(state);
      const started = yield* first.start({ userId: "u1", email: "a@example.com" });
      const second = onboarding(state, "onboarding", 2);

      const result = yield* Effect.exit(second.advance(started.id));
      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) {
        const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
        expect(error).toBeInstanceOf(WorkflowDefinitionError);
      }
      expect(state.create).toBe(0);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("compensates every execution of a looping step", () =>
    Effect.gen(function* () {
      let compensation = 0;
      const LoopContext = Schema.Struct({ count: Schema.Int });
      type LoopContext = typeof LoopContext.Type;
      const flow = Workflow.define({
        name: "loop",
        input: Schema.Struct({}),
        context: LoopContext,
        initial: "work",
        initialize: () => ({ count: 0 }),
        steps: [
          Workflow.task<LoopContext, never>({
            name: "work",
            run: (context) => Effect.succeed({ count: context.count + 1 }),
            compensate: () =>
              Effect.sync(() => {
                compensation += 1;
              }),
          }),
          Workflow.human<LoopContext, {}, never>({
            name: "wait",
            view: () =>
              view({
                title: "Wait",
                body: "Waiting",
                fields: [],
                actions: [{ id: "ok", label: "OK" }],
              }),
            response: Schema.Struct({}),
            apply: (context) => Effect.succeed(context),
          }),
        ],
        transitions: [
          Workflow.transition<LoopContext>("work", "work", (context) => context.count < 2),
          Workflow.transition<LoopContext>("work", "wait", (context) => context.count >= 2),
        ],
      });

      const started = yield* flow.start({});
      const waiting = yield* flow.run(started.id);
      expect(WorkflowOutcome.$is("Waiting")(waiting)).toBe(true);

      const cancelled = yield* flow.cancel(started.id);
      expect(WorkflowOutcome.$is("Cancelled")(cancelled)).toBe(true);
      expect(compensation).toBe(2);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("reclaims a compensation abandoned by a crashed process", () =>
    Effect.gen(function* () {
      const state = counts();
      const flow = onboarding(state);
      const store = yield* WorkflowRunStore;
      const started = yield* flow.start({ userId: "u1", email: "a@example.com" });
      const advanced = yield* flow.advance(started.id);
      const run = WorkflowOutcome.$is("Running")(advanced) ? advanced.run : advanced.run;
      const execution = run.history[0]?.execution;
      expect(execution).toBeDefined();

      yield* store.update(run.id, run.version, (current) => ({
        ...current,
        status: "compensating",
        resolution: "cancelled",
        history: [
          ...current.history,
          {
            name: "create",
            attempt: 1,
            status: "compensating",
            at: 1,
            compensates: execution,
          },
        ],
        updatedAt: 1,
      }));

      const cancelled = yield* flow.cancel(run.id);
      expect(WorkflowOutcome.$is("Cancelled")(cancelled)).toBe(true);
      expect(state.compensation).toBe(1);
      const final = Option.getOrUndefined(yield* store.get(run.id));
      expect(
        final?.history.some(
          (record) => record.status === "compensated" && record.compensates === execution,
        ),
      ).toBe(true);
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("exposes step phases for diagnostics", () => {
    expect(StepPhase).toBeDefined();
    const status: RunStatus = "waiting";
    expect(status).toBe("waiting");
    return Effect.void;
  });
});
