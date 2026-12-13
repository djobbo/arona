import {
  advanceSession,
  checkSessionMutable,
  SessionAdvance,
  type SessionMutation,
} from "./advance";
import {
  SessionClosed,
  SessionExpired,
  sessionClosed,
  sessionExpired,
  type MessageSession,
} from "./schema";

/** The lease fields a store reads before deciding one mutation. */
export interface MutationLease {
  readonly owner: string;
  readonly until: number;
}

export interface MutationGuardInput {
  readonly current: MessageSession;
  readonly now: number;
  /**
   * A value, or a factory evaluated only after the guards pass. The factory
   * keeps `setState` from running its callback on a conflicting write.
   */
  readonly mutation: SessionMutation | (() => SessionMutation);
  /** Set for compare-and-set mutations; omitted for close/attach. */
  readonly expectedVersion?: number | undefined;
  /** Set when the caller must hold a live lease. */
  readonly leaseOwner?: string | undefined;
  /** The stored lease, when the store keeps one separately. */
  readonly lease?: MutationLease | undefined;
}

/**
 * The one place a store decides whether a mutation may commit.
 *
 * Precedence is fixed: a closed or expired record wins, then a missing/foreign
 * lease, then a stale version. Every adapter maps these outcomes to the same
 * tagged errors, so the same request cannot produce different error tags in
 * different stores.
 */
export type MutationDecision =
  | { readonly kind: "ok"; readonly session: MessageSession }
  | { readonly kind: "closed"; readonly error: SessionClosed }
  | { readonly kind: "expired"; readonly error: SessionExpired }
  | { readonly kind: "leaseLost" }
  | { readonly kind: "conflict"; readonly actual: number };

export const decideMutation = (input: MutationGuardInput): MutationDecision => {
  const blocked = checkSessionMutable(input.current, input.now);
  if (blocked instanceof SessionClosed) {
    return { kind: "closed", error: blocked };
  }
  if (blocked instanceof SessionExpired) {
    return { kind: "expired", error: blocked };
  }

  if (input.leaseOwner !== undefined) {
    const lease = input.lease;
    if (lease === undefined || lease.owner !== input.leaseOwner || lease.until <= input.now) {
      return { kind: "leaseLost" };
    }
  }

  if (input.expectedVersion !== undefined && input.current.version !== input.expectedVersion) {
    return { kind: "conflict", actual: input.current.version };
  }

  const advanced = advanceSession(
    input.current,
    typeof input.mutation === "function" ? input.mutation() : input.mutation,
  );
  if (SessionAdvance.$is("closed")(advanced)) {
    return { kind: "closed", error: sessionClosed(input.current.id) };
  }
  if (SessionAdvance.$is("expired")(advanced)) {
    return { kind: "expired", error: sessionExpired(input.current.id, advanced.expiresAt) };
  }
  return { kind: "ok", session: advanced.session };
};
