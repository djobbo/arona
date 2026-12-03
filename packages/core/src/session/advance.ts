import type { Renderer } from "effect/ui";
import { Data } from "effect";
import {
  GONE,
  IllegalTransitionError,
  isExpired,
  sessionAllows,
  sessionMachine,
  transitionOrThrow,
  type SessionEvent,
  type SessionStatus,
} from "../state-machine";
import {
  SessionClosed,
  SessionExpired,
  sessionClosed,
  sessionExpired,
  type MessageSession,
  type SessionMessageRef,
} from "./schema";

export const checkSessionMutable = (
  session: MessageSession,
  now: number,
): SessionClosed | SessionExpired | undefined => {
  // Closed wins over expired: a closed record is terminal, and the error
  // should not change just because the clock passed `expiresAt`.
  if (session.status === "closed") return sessionClosed(session.id);
  if (isExpired(session, now)) {
    return sessionExpired(session.id, session.expiresAt!);
  }
  return undefined;
};

export const isActive = (session: MessageSession, now: number): boolean =>
  session.status !== "closed" && !isExpired(session, now);

/** A store mutation, with the timestamp chosen by the caller. */
export type SessionMutation = Data.TaggedEnum<{
  update: {
    readonly now: number;
    readonly update: (current: MessageSession) => MessageSession;
  };
  setState: { readonly now: number; readonly state: Renderer.State };
  attachMessage: { readonly now: number; readonly message: SessionMessageRef };
  close: { readonly now: number };
}>;

export const SessionMutation = Data.taggedEnum<SessionMutation>();

export type SessionAdvance = Data.TaggedEnum<{
  ok: { readonly session: MessageSession };
  closed: {};
  expired: { readonly expiresAt: number };
}>;

export const SessionAdvance = Data.taggedEnum<SessionAdvance>();

/**
 * The single implementation of a session transition.
 *
 * Every store computes its next record through this function, so version
 * bumps, the pending→active move, timestamps and the closed/expired guards
 * cannot drift between memory, file, D1 and KV.
 */
const statusAfter = (current: MessageSession, event: SessionEvent): SessionStatus => {
  // The caller has already checked mutability and expiry, so an illegal edge
  // here means the declaration and the store disagree. Throw instead of
  // silently keeping the old status.
  const next = transitionOrThrow(sessionMachine, current.status, event);
  if (next === GONE) {
    // `sweep` is the only edge to `gone`; a stored-status mutation that
    // reaches it is a declaration bug, not a state the store can persist.
    throw new IllegalTransitionError(sessionMachine.id, current.status, event);
  }
  return next;
};

export const advanceSession = (
  current: MessageSession,
  mutation: SessionMutation,
): SessionAdvance => {
  const blockedAdvance = (now: number, event: SessionEvent): SessionAdvance | undefined => {
    const blocked = checkSessionMutable(current, now);
    if (blocked instanceof SessionClosed) return SessionAdvance.closed();
    if (blocked instanceof SessionExpired) {
      return SessionAdvance.expired({ expiresAt: blocked.expiresAt });
    }
    // Closed and expiry are decided above. The machine still rejects an event
    // that those two guards allow, so a declaration change shows up here.
    if (!sessionAllows(current.status, current.expiresAt, now, event)) {
      return SessionAdvance.closed();
    }
    return undefined;
  };

  return SessionMutation.$match(mutation, {
    close: (mutation) => {
      if (current.status === "closed") return SessionAdvance.ok({ session: current });
      return SessionAdvance.ok({
        session: {
          ...current,
          status: "closed",
          version: current.version + 1,
          updatedAt: mutation.now,
        },
      });
    },
    update: (mutation) =>
      blockedAdvance(mutation.now, "interactionStored") ??
      SessionAdvance.ok({
        session: {
          ...mutation.update(current),
          id: current.id,
          status: statusAfter(current, "interactionStored"),
          createdAt: current.createdAt,
          version: current.version + 1,
          updatedAt: mutation.now,
        },
      }),
    setState: (mutation) =>
      blockedAdvance(mutation.now, "stateStored") ??
      SessionAdvance.ok({
        session: {
          ...current,
          status: statusAfter(current, "stateStored"),
          state: mutation.state,
          updatedAt: mutation.now,
        },
      }),
    attachMessage: (mutation) =>
      blockedAdvance(mutation.now, "messageAttached") ??
      SessionAdvance.ok({
        session: {
          ...current,
          status: statusAfter(current, "messageAttached"),
          message: mutation.message,
          updatedAt: mutation.now,
        },
      }),
  });
};

type SessionAdvanceFailure =
  | ReturnType<typeof SessionAdvance.closed>
  | ReturnType<typeof SessionAdvance.expired>;

/** Converts an `advanceSession` failure into the store's tagged error. */
export const advanceError = (
  id: string,
  advance: SessionAdvanceFailure,
): SessionClosed | SessionExpired =>
  SessionAdvance.$is("closed")(advance) ? sessionClosed(id) : sessionExpired(id, advance.expiresAt);
