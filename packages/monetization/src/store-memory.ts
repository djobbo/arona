import { Data, Effect, HashMap, Layer, Option, Ref } from "effect";
import { resolveEntitlements } from "./entitlement";
import { GrantConflict, TrialConflict } from "./errors";
import type {
  EndTrialInput,
  Grant,
  GrantInput,
  Plan,
  RevokeGrantByKeyInput,
  RevokeGrantInput,
  Sku,
  Trial,
  TrialInput,
} from "./schema";
import { grantIdFor, trialIdFor } from "./schema";
import { EntitlementStore, type SweepResult } from "./store";

interface MemoryState {
  readonly plans: HashMap.HashMap<string, Plan>;
  readonly skus: HashMap.HashMap<string, Sku>;
  readonly grants: HashMap.HashMap<string, Grant>;
  readonly grantsBySubject: HashMap.HashMap<string, HashMap.HashMap<string, Grant>>;
  readonly grantsByKey: HashMap.HashMap<string, string>;
  readonly trials: HashMap.HashMap<string, Trial>;
  readonly trialsBySubject: HashMap.HashMap<string, HashMap.HashMap<string, Trial>>;
  readonly events: HashMap.HashMap<string, number>;
}

const hget = <K, V>(map: HashMap.HashMap<K, V>, key: K): V | undefined =>
  Option.getOrUndefined(HashMap.get(map, key));

const empty = (): MemoryState => ({
  plans: HashMap.empty(),
  skus: HashMap.empty(),
  grants: HashMap.empty(),
  grantsBySubject: HashMap.empty(),
  grantsByKey: HashMap.empty(),
  trials: HashMap.empty(),
  trialsBySubject: HashMap.empty(),
  events: HashMap.empty(),
});

const indexGrant = (
  index: HashMap.HashMap<string, HashMap.HashMap<string, Grant>>,
  grant: Grant,
): HashMap.HashMap<string, HashMap.HashMap<string, Grant>> => {
  const current = hget(index, grant.subject) ?? HashMap.empty<string, Grant>();
  return HashMap.set(index, grant.subject, HashMap.set(current, grant.id, grant));
};

const indexTrial = (
  index: HashMap.HashMap<string, HashMap.HashMap<string, Trial>>,
  trial: Trial,
): HashMap.HashMap<string, HashMap.HashMap<string, Trial>> => {
  const current = hget(index, trial.subject) ?? HashMap.empty<string, Trial>();
  return HashMap.set(index, trial.subject, HashMap.set(current, trial.id, trial));
};

type GrantOutcome = Data.TaggedEnum<{
  created: { readonly grant: Grant };
  replay: { readonly grant: Grant };
  conflict: { readonly existing: Grant };
}>;

const GrantOutcome = Data.taggedEnum<GrantOutcome>();

type RevokeOutcome = Data.TaggedEnum<{
  missing: {};
  replay: { readonly grant: Grant };
  revoked: { readonly grant: Grant };
  conflict: { readonly existing: Grant };
}>;

const RevokeOutcome = Data.taggedEnum<RevokeOutcome>();

type TrialOutcome = Data.TaggedEnum<{
  created: { readonly trial: Trial };
  replay: { readonly trial: Trial };
  conflict: { readonly existing: Trial };
}>;

const TrialOutcome = Data.taggedEnum<TrialOutcome>();

type EndTrialOutcome = Data.TaggedEnum<{
  missing: {};
  replay: { readonly trial: Trial };
  ended: { readonly trial: Trial };
  conflict: { readonly existing: Trial };
}>;

const EndTrialOutcome = Data.taggedEnum<EndTrialOutcome>();

const grantConflict = (input: GrantInput, existing: Grant): GrantConflict =>
  new GrantConflict({
    message: `Idempotency key ${input.idempotencyKey} belongs to ${existing.subject}`,
    idempotencyKey: input.idempotencyKey,
    subject: input.subject,
    existingSubject: existing.subject,
    code: "monetization/grant-conflict",
    repair: "Use one idempotency key per provider subscription and subject pair.",
  });

const trialConflict = (input: TrialInput, existing: Trial): TrialConflict =>
  new TrialConflict({
    message: `Trial ${existing.id} already exists for ${input.subject}/${input.planId}`,
    subject: input.subject,
    planId: input.planId,
    code: "monetization/trial-conflict",
    repair: "Use one trial per subject and plan, or end the existing trial first.",
  });

const makeGrant = (input: GrantInput): Grant => ({
  id: grantIdFor(input.idempotencyKey),
  idempotencyKey: input.idempotencyKey,
  subject: input.subject,
  entitlements: input.entitlements,
  source: input.source,
  status: "active",
  grantedAt: input.grantedAt,
  ...(input.planId === undefined ? {} : { planId: input.planId }),
  ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
});

const makeTrial = (input: TrialInput): Trial => ({
  id: trialIdFor(input.subject, input.planId),
  subject: input.subject,
  planId: input.planId,
  entitlements: input.entitlements,
  startedAt: input.startedAt,
  expiresAt: input.expiresAt,
});

/**
 * A per-process store backed by persistent Effect collections.
 *
 * Reads use a subject index, so entitlement checks never scan the store.
 */
export const memoryEntitlementStore: Effect.Effect<EntitlementStore["Service"]> = Effect.gen(
  function* () {
    const ref = yield* Ref.make<MemoryState>(empty());

    const grant = (input: GrantInput): Effect.Effect<Grant, GrantConflict> =>
      Effect.gen(function* () {
        const outcome = yield* Ref.modify(ref, (state): readonly [GrantOutcome, MemoryState] => {
          const existingId = hget(state.grantsByKey, input.idempotencyKey);
          const existing = existingId === undefined ? undefined : hget(state.grants, existingId);
          if (existing !== undefined) {
            if (existing.subject !== input.subject) {
              return [GrantOutcome.conflict({ existing }), state];
            }
            // A provider renewal or plan change reuses the idempotency key.
            // Refresh the mutable fields instead of replaying the old grant.
            const refreshed = makeGrant(input);
            const next: Grant = { ...refreshed, id: existing.id };
            return [
              GrantOutcome.replay({ grant: next }),
              {
                ...state,
                grants: HashMap.set(state.grants, next.id, next),
                grantsBySubject: indexGrant(state.grantsBySubject, next),
              },
            ];
          }
          const next = makeGrant(input);
          return [
            GrantOutcome.created({ grant: next }),
            {
              ...state,
              grants: HashMap.set(state.grants, next.id, next),
              grantsByKey: HashMap.set(state.grantsByKey, next.idempotencyKey, next.id),
              grantsBySubject: indexGrant(state.grantsBySubject, next),
            },
          ];
        });
        return yield* GrantOutcome.$match(outcome, {
          created: ({ grant }) => Effect.succeed(grant),
          replay: ({ grant }) => Effect.succeed(grant),
          conflict: ({ existing }) => Effect.fail(grantConflict(input, existing)),
        });
      });

    const revokeById = (
      subject: string,
      grantId: string,
      revokedAt: number,
    ): Effect.Effect<Option.Option<Grant>, GrantConflict> =>
      Effect.gen(function* () {
        const outcome = yield* Ref.modify(ref, (state): readonly [RevokeOutcome, MemoryState] => {
          const existing = hget(state.grants, grantId);
          if (existing === undefined) return [RevokeOutcome.missing(), state];
          if (existing.subject !== subject) {
            return [RevokeOutcome.conflict({ existing }), state];
          }
          if (existing.status !== "active") {
            return [RevokeOutcome.replay({ grant: existing }), state];
          }
          const next: Grant = {
            ...existing,
            status: "revoked",
            revokedAt,
          };
          return [
            RevokeOutcome.revoked({ grant: next }),
            {
              ...state,
              grants: HashMap.set(state.grants, next.id, next),
              grantsBySubject: indexGrant(state.grantsBySubject, next),
            },
          ];
        });
        return yield* RevokeOutcome.$match(outcome, {
          missing: () => Effect.succeedNone,
          replay: ({ grant }) => Effect.succeedSome(grant),
          revoked: ({ grant }) => Effect.succeedSome(grant),
          conflict: ({ existing }) =>
            Effect.fail(
              new GrantConflict({
                message: `Grant ${existing.id} belongs to ${existing.subject}`,
                idempotencyKey: existing.idempotencyKey,
                subject,
                existingSubject: existing.subject,
                code: "monetization/grant-conflict",
                repair: "Check the subject before revoking a grant.",
              }),
            ),
        });
      });

    const startTrial = (input: TrialInput): Effect.Effect<Trial, TrialConflict> =>
      Effect.gen(function* () {
        const outcome = yield* Ref.modify(ref, (state): readonly [TrialOutcome, MemoryState] => {
          const existing = hget(state.trials, trialIdFor(input.subject, input.planId));
          if (existing !== undefined) return [TrialOutcome.replay({ trial: existing }), state];
          const next = makeTrial(input);
          return [
            TrialOutcome.created({ trial: next }),
            {
              ...state,
              trials: HashMap.set(state.trials, next.id, next),
              trialsBySubject: indexTrial(state.trialsBySubject, next),
            },
          ];
        });
        return yield* TrialOutcome.$match(outcome, {
          created: ({ trial }) => Effect.succeed(trial),
          replay: ({ trial }) => Effect.succeed(trial),
          conflict: ({ existing }) => Effect.fail(trialConflict(input, existing)),
        });
      });

    const endTrial = (input: EndTrialInput): Effect.Effect<Option.Option<Trial>, TrialConflict> =>
      Effect.gen(function* () {
        const outcome = yield* Ref.modify(ref, (state): readonly [EndTrialOutcome, MemoryState] => {
          const existing = hget(state.trials, trialIdFor(input.subject, input.planId));
          if (existing === undefined) return [EndTrialOutcome.missing(), state];
          if (existing.subject !== input.subject || existing.planId !== input.planId) {
            return [EndTrialOutcome.conflict({ existing }), state];
          }
          if (existing.endedAt !== undefined) {
            return [EndTrialOutcome.replay({ trial: existing }), state];
          }
          const next: Trial = { ...existing, endedAt: input.endedAt };
          return [
            EndTrialOutcome.ended({ trial: next }),
            {
              ...state,
              trials: HashMap.set(state.trials, next.id, next),
              trialsBySubject: indexTrial(state.trialsBySubject, next),
            },
          ];
        });
        return yield* EndTrialOutcome.$match(outcome, {
          missing: () => Effect.succeedNone,
          replay: ({ trial }) => Effect.succeedSome(trial),
          ended: ({ trial }) => Effect.succeedSome(trial),
          conflict: ({ existing }) =>
            Effect.fail(
              new TrialConflict({
                message: `Trial ${existing.id} does not belong to ${input.subject}/${input.planId}`,
                subject: input.subject,
                planId: input.planId,
                code: "monetization/trial-conflict",
                repair: "Check the subject and plan before ending a trial.",
              }),
            ),
        });
      });

    const recordEvent = (eventId: string, now: number): Effect.Effect<boolean> =>
      Ref.modify(ref, (state) => {
        if (HashMap.has(state.events, eventId)) return [false, state];
        return [true, { ...state, events: HashMap.set(state.events, eventId, now) }];
      });

    const sweepExpired = (now: number): Effect.Effect<SweepResult> =>
      Ref.modify(ref, (state) => {
        let grants = state.grants;
        let grantsBySubject = state.grantsBySubject;
        let trials = state.trials;
        let trialsBySubject = state.trialsBySubject;
        let expiredGrants = 0;
        let expiredTrials = 0;

        for (const [id, grant] of HashMap.toEntries(state.grants)) {
          if (
            grant.status === "active" &&
            grant.expiresAt !== undefined &&
            grant.expiresAt <= now
          ) {
            const next: Grant = { ...grant, status: "expired" };
            grants = HashMap.set(grants, id, next);
            grantsBySubject = indexGrant(grantsBySubject, next);
            expiredGrants++;
          }
        }

        for (const [id, trial] of HashMap.toEntries(state.trials)) {
          if (trial.endedAt === undefined && trial.expiresAt <= now) {
            const next: Trial = { ...trial, endedAt: trial.expiresAt };
            trials = HashMap.set(trials, id, next);
            trialsBySubject = indexTrial(trialsBySubject, next);
            expiredTrials++;
          }
        }

        return [
          { grants: expiredGrants, trials: expiredTrials },
          { ...state, grants, grantsBySubject, trials, trialsBySubject },
        ];
      });

    const shape: EntitlementStore["Service"] = {
      putPlan: (plan) =>
        Ref.update(ref, (state) => ({ ...state, plans: HashMap.set(state.plans, plan.id, plan) })),
      getPlan: (id) => Ref.get(ref).pipe(Effect.map((state) => HashMap.get(state.plans, id))),
      listPlans: Ref.get(ref).pipe(Effect.map((state) => Array.from(HashMap.values(state.plans)))),

      putSku: (sku) =>
        Ref.update(ref, (state) => ({ ...state, skus: HashMap.set(state.skus, sku.id, sku) })),
      getSku: (id) => Ref.get(ref).pipe(Effect.map((state) => HashMap.get(state.skus, id))),
      listSkus: Ref.get(ref).pipe(Effect.map((state) => Array.from(HashMap.values(state.skus)))),

      grant,
      getGrant: (id) => Ref.get(ref).pipe(Effect.map((state) => HashMap.get(state.grants, id))),
      grantsFor: (subject) =>
        Ref.get(ref).pipe(
          Effect.map((state) =>
            Array.from(HashMap.values(hget(state.grantsBySubject, subject) ?? HashMap.empty())),
          ),
        ),
      revoke: (input: RevokeGrantInput) =>
        revokeById(input.subject, input.grantId, input.revokedAt),
      revokeByKey: (input: RevokeGrantByKeyInput) =>
        Effect.gen(function* () {
          const state = yield* Ref.get(ref);
          const grantId = hget(state.grantsByKey, input.idempotencyKey);
          if (grantId === undefined) return Option.none<Grant>();
          return yield* revokeById(input.subject, grantId, input.revokedAt);
        }),

      startTrial,
      endTrial,
      trialFor: (subject, planId) =>
        Ref.get(ref).pipe(
          Effect.map((state) => HashMap.get(state.trials, trialIdFor(subject, planId))),
        ),
      trialsFor: (subject) =>
        Ref.get(ref).pipe(
          Effect.map((state) =>
            Array.from(HashMap.values(hget(state.trialsBySubject, subject) ?? HashMap.empty())),
          ),
        ),

      entitlementsFor: (subject, now) =>
        Ref.get(ref).pipe(
          Effect.map((state) =>
            resolveEntitlements(
              subject,
              Array.from(HashMap.values(hget(state.grantsBySubject, subject) ?? HashMap.empty())),
              Array.from(HashMap.values(hget(state.trialsBySubject, subject) ?? HashMap.empty())),
              now,
            ),
          ),
        ),
      hasEntitlement: (subject, feature, now) =>
        Ref.get(ref).pipe(
          Effect.map((state) =>
            resolveEntitlements(
              subject,
              Array.from(HashMap.values(hget(state.grantsBySubject, subject) ?? HashMap.empty())),
              Array.from(HashMap.values(hget(state.trialsBySubject, subject) ?? HashMap.empty())),
              now,
            ).some((entitlement) => entitlement.feature === feature),
          ),
        ),

      recordEvent,

      sweepExpired,
    };

    return shape;
  },
);

/** Memory store constructors for tests and single-process bots. */
export const MemoryStore = {
  make: memoryEntitlementStore,
  layer: (): Layer.Layer<EntitlementStore> =>
    Layer.effect(EntitlementStore, memoryEntitlementStore),
} as const;
