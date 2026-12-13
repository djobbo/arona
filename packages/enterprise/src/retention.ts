import { Data, Schema } from "effect";
import { DataClass } from "./data-classification.ts";

/**
 * Retention policy.
 *
 * A record with no matching rule is retained indefinitely. A rule with a
 * zero-day maximum expires immediately. Matching is by data class and the
 * first matching rule wins.
 */

export const RetentionAction = Schema.Literals(["delete", "anonymize"]);
export type RetentionAction = typeof RetentionAction.Type;

export class RetentionRule extends Schema.Class<RetentionRule, { readonly brand: unique symbol }>(
  "RetentionRule",
)({
  dataClass: DataClass,
  /** Maximum age in whole days. */
  maxAgeDays: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  action: RetentionAction,
}) {}

export class RetentionPolicy extends Schema.Class<
  RetentionPolicy,
  { readonly brand: unique symbol }
>("RetentionPolicy")({
  rules: Schema.Array(RetentionRule),
}) {}

/** The minimum a record must expose to be swept. */
export class RetentionRecord extends Schema.Class<
  RetentionRecord,
  { readonly brand: unique symbol }
>("RetentionRecord")({
  id: Schema.NonEmptyString,
  dataClass: DataClass,
  /** Epoch milliseconds. */
  createdAt: Schema.Finite,
}) {}

export type RetentionDecision = Data.TaggedEnum<{
  Retain: { readonly reason: "no_rule" | "within_retention" };
  Expire: { readonly rule: RetentionRule; readonly ageDays: number };
}>;

export const RetentionDecision = Data.taggedEnum<RetentionDecision>();

export const MILLIS_PER_DAY = 86_400_000;

const ageInDays = (createdAt: number, now: number): number =>
  Math.max(0, Math.floor((now - createdAt) / MILLIS_PER_DAY));

/** Decides one record without mutating it. */
export const retentionDecision = (
  policy: RetentionPolicy,
  record: RetentionRecord,
  now: number,
): RetentionDecision => {
  const rule = policy.rules.find((candidate) => candidate.dataClass === record.dataClass);
  if (rule === undefined) return RetentionDecision.Retain({ reason: "no_rule" });
  const ageDays = ageInDays(record.createdAt, now);
  if (ageDays >= rule.maxAgeDays) {
    return RetentionDecision.Expire({ rule, ageDays });
  }
  return RetentionDecision.Retain({ reason: "within_retention" });
};

export interface RetentionSweep {
  readonly retained: ReadonlyArray<RetentionRecord>;
  readonly delete: ReadonlyArray<RetentionRecord>;
  readonly anonymize: ReadonlyArray<RetentionRecord>;
}

/**
 * Groups records by the action a retention job should take. Deleting or
 * anonymising the underlying rows is the caller's responsibility.
 */
export const sweepRetention = (
  policy: RetentionPolicy,
  records: ReadonlyArray<RetentionRecord>,
  now: number,
): RetentionSweep => {
  const retained: Array<RetentionRecord> = [];
  const toDelete: Array<RetentionRecord> = [];
  const toAnonymize: Array<RetentionRecord> = [];

  for (const record of records) {
    const decision = retentionDecision(policy, record, now);
    RetentionDecision.$match(decision, {
      Retain: () => {
        retained.push(record);
      },
      Expire: ({ rule }) => {
        if (rule.action === "delete") toDelete.push(record);
        else toAnonymize.push(record);
      },
    });
  }

  return { retained, delete: toDelete, anonymize: toAnonymize };
};
