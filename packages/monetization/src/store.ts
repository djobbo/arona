import { Context, type Effect, type Option } from "effect";
import type { GrantConflict, StoreError, TrialConflict } from "./errors";
import type {
  EndTrialInput,
  Entitlement,
  Grant,
  GrantInput,
  Plan,
  RevokeGrantByKeyInput,
  RevokeGrantInput,
  Sku,
  Trial,
  TrialInput,
} from "./schema";

/** The number of rows a sweep changed. */
export interface SweepResult {
  readonly grants: number;
  readonly trials: number;
}

/**
 * The persistence contract for plans, SKUs, grants, trials, and webhook
 * deduplication.
 *
 * Every mutation is idempotent. Expired grants and trials stay readable for
 * audit, but {@link EntitlementStoreShape.entitlementsFor} never returns them.
 */
export interface EntitlementStoreShape {
  readonly putPlan: (plan: Plan) => Effect.Effect<void, StoreError>;
  readonly getPlan: (id: string) => Effect.Effect<Option.Option<Plan>, StoreError>;
  readonly listPlans: Effect.Effect<ReadonlyArray<Plan>, StoreError>;

  readonly putSku: (sku: Sku) => Effect.Effect<void, StoreError>;
  readonly getSku: (id: string) => Effect.Effect<Option.Option<Sku>, StoreError>;
  readonly listSkus: Effect.Effect<ReadonlyArray<Sku>, StoreError>;

  /** Creates a grant once per idempotency key and returns the existing grant on replay. */
  readonly grant: (input: GrantInput) => Effect.Effect<Grant, StoreError | GrantConflict>;
  readonly getGrant: (id: string) => Effect.Effect<Option.Option<Grant>, StoreError>;
  /** Every grant for a subject, including revoked and expired grants. */
  readonly grantsFor: (subject: string) => Effect.Effect<ReadonlyArray<Grant>, StoreError>;
  readonly revoke: (
    input: RevokeGrantInput,
  ) => Effect.Effect<Option.Option<Grant>, StoreError | GrantConflict>;
  readonly revokeByKey: (
    input: RevokeGrantByKeyInput,
  ) => Effect.Effect<Option.Option<Grant>, StoreError | GrantConflict>;

  /** Starts a trial once per subject and plan. Replays return the existing trial. */
  readonly startTrial: (input: TrialInput) => Effect.Effect<Trial, StoreError | TrialConflict>;
  readonly endTrial: (
    input: EndTrialInput,
  ) => Effect.Effect<Option.Option<Trial>, StoreError | TrialConflict>;
  readonly trialFor: (
    subject: string,
    planId: string,
  ) => Effect.Effect<Option.Option<Trial>, StoreError>;
  readonly trialsFor: (subject: string) => Effect.Effect<ReadonlyArray<Trial>, StoreError>;

  /** The active, non-expired access for a subject at `now`. */
  readonly entitlementsFor: (
    subject: string,
    now: number,
  ) => Effect.Effect<ReadonlyArray<Entitlement>, StoreError>;
  readonly hasEntitlement: (
    subject: string,
    feature: string,
    now: number,
  ) => Effect.Effect<boolean, StoreError>;

  /**
   * Records a provider event id. Returns `true` the first time and `false` on
   * a replay, which makes webhook handlers exactly-once for one store.
   */
  readonly recordEvent: (eventId: string, now: number) => Effect.Effect<boolean, StoreError>;

  /** Marks expired grants and trials so operators can see history without scanning expiry. */
  readonly sweepExpired: (now: number) => Effect.Effect<SweepResult, StoreError>;
}

/** The store service used by guards, provider sync, and application code. */
export class EntitlementStore extends Context.Service<EntitlementStore, EntitlementStoreShape>()(
  "@arona/monetization/EntitlementStore",
) {}
