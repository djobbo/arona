import type { Renderer } from "effect/ui";
import { Context, DateTime, Effect, HashMap, Match, Option, PlatformError, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { CodedErrorFields } from "../error";
import { LEASE_FREE, LeaseState, type Lease } from "../state-machine";

/** The prefix that marks an Arona interaction id. */
export const INTERACTION_ID_PREFIX = "ar1";

/** Where a resumed message lives on the platform. */
export const SessionMessageRef = Schema.Struct({
  id: Schema.String,
  channelId: Schema.optional(Schema.String),
  guildId: Schema.optional(Schema.String),
});
export type SessionMessageRef = typeof SessionMessageRef.Type;

/** The encoded Effect UI model tree persisted for one message. */
export const MessageSessionState = Schema.Record(Schema.String, Schema.Unknown);

/** How a durable timer repeats. */
export const TimerKind = Schema.Literals(["after", "every", "at"]);
export type TimerKind = typeof TimerKind.Type;

/**
 * One durable timer, persisted with its session.
 *
 * `dueAt` is an absolute epoch millisecond so a restart can fire an overdue
 * timer immediately. `firedAt` marks a completed one-shot; `every` records
 * keep their next `dueAt` instead. `message` is the encoded component message
 * the timer dispatches.
 */
export const TimerRecord = Schema.Struct({
  id: Schema.String,
  kind: TimerKind,
  dueAt: Schema.Finite,
  intervalMs: Schema.optional(Schema.Finite),
  message: Schema.Unknown,
  firedAt: Schema.optional(Schema.Finite),
});
export type TimerRecord = typeof TimerRecord.Type;

/**
 * Everything needed to rebuild one rendered message in another process.
 *
 * `state` is the encoded Effect UI model tree from `Root.snapshot`. `props`
 * is caller-encoded and must be serialisable when the store is durable.
 */
export const MessageSessionSchema = Schema.Struct({
  id: Schema.String,
  /** The state version the message on the platform shows. Bumped per interaction. */
  version: Schema.Int,
  status: Schema.Literals(["pending", "active", "closed"]),
  /** Registered component key, resolved by the platform integration. */
  component: Schema.String,
  /** Application build fingerprint. Empty means "do not check". */
  build: Schema.String,
  props: Schema.Unknown,
  state: Schema.optional(MessageSessionState),
  /** Durable timers attached to the mounted component. */
  timers: Schema.optional(Schema.Array(TimerRecord)),
  message: Schema.optional(SessionMessageRef),
  ephemeral: Schema.Boolean,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  expiresAt: Schema.optional(Schema.Finite),
  lastInteractionId: Schema.optional(Schema.String),
});
export type MessageSession = typeof MessageSessionSchema.Type;

/** The session pieces encoded in every generated interaction id. */
export const InteractionIdParts = Schema.Struct({
  sessionId: Schema.String,
  version: Schema.Int,
  /** The node's own key: an auto ordinal or the author's custom id. */
  key: Schema.String,
});
export type InteractionIdParts = typeof InteractionIdParts.Type;

/**
 * Stable, machine-readable codes for session failures.
 *
 * Codes are for logs, metrics and API responses; the tag names and messages
 * stay free to change. Pair every code with {@link SessionRepair}.
 */
export const SessionErrorCode = {
  store: "session/store",
  notFound: "session/not-found",
  conflict: "session/conflict",
  alreadyExists: "session/already-exists",
  closed: "session/closed",
  expired: "session/expired",
  leaseLost: "session/lease-lost",
  inconsistentStore: "session/inconsistent-store",
} as const;

export type SessionErrorCode = (typeof SessionErrorCode)[keyof typeof SessionErrorCode];

/**
 * What a caller should do next. This is the "information scent" half of an
 * error: the tag says what failed, this says where to go.
 */
export const SessionRepair = {
  store: "Check the store connection and retry the operation.",
  notFound: "Start a new session or resume from the stored message id.",
  conflict:
    "Re-read the session and retry against the stored version; the client heals automatically.",
  alreadyExists: "Use a new session id or resume the existing session.",
  closed: "Mount a new message; a closed session cannot be mutated.",
  expired: "Start a new session; sweep may remove the expired record.",
  leaseLost: "Another writer holds the session; retry after its lease expires.",
  inconsistentStore: "Use a store with compare-and-set (SQLite or D1) for resumable sessions.",
} as const;

/** A store could not complete an operation. */
export class SessionStoreError extends Schema.TaggedError<
  SessionStoreError,
  { readonly brand: unique symbol }
>()("SessionStoreError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/** A session id was not found. */
export class SessionNotFound extends Schema.TaggedError<
  SessionNotFound,
  { readonly brand: unique symbol }
>()("SessionNotFound", {
  id: Schema.String,
  ...CodedErrorFields,
}) {}

/** The caller's expected version is not the stored version. */
export class SessionConflict extends Schema.TaggedError<
  SessionConflict,
  { readonly brand: unique symbol }
>()("SessionConflict", {
  id: Schema.String,
  expected: Schema.Int,
  actual: Schema.Int,
  ...CodedErrorFields,
}) {}

/** A new session reused an existing id. */
export class SessionAlreadyExists extends Schema.TaggedError<
  SessionAlreadyExists,
  { readonly brand: unique symbol }
>()("SessionAlreadyExists", {
  id: Schema.String,
  ...CodedErrorFields,
}) {}

/** The session is closed and rejects mutations. */
export class SessionClosed extends Schema.TaggedError<
  SessionClosed,
  { readonly brand: unique symbol }
>()("SessionClosed", {
  id: Schema.String,
  ...CodedErrorFields,
}) {}

/** The session has expired but `sweep` has not removed it yet. */
export class SessionExpired extends Schema.TaggedError<
  SessionExpired,
  { readonly brand: unique symbol }
>()("SessionExpired", {
  id: Schema.String,
  expiresAt: Schema.Finite,
  ...CodedErrorFields,
}) {}

/** The interaction lost its writer lease before it could store state. */
export class SessionLeaseLost extends Schema.TaggedError<
  SessionLeaseLost,
  { readonly brand: unique symbol }
>()("SessionLeaseLost", {
  id: Schema.String,
  owner: Schema.String,
  ...CodedErrorFields,
}) {}

/**
 * The store cannot honor the session protocol.
 *
 * KV is eventually consistent and has no atomic compare-and-set, so a
 * concurrent writer can overwrite another. Mounting a resumable session with
 * leases on such a store is refused instead of silently corrupting state.
 */
export class SessionStoreInconsistent extends Schema.TaggedError<
  SessionStoreInconsistent,
  { readonly brand: unique symbol }
>()("SessionStoreInconsistent", {
  consistency: Schema.String,
  ...CodedErrorFields,
}) {}

export type MutationError =
  | SessionStoreError
  | SessionNotFound
  | SessionConflict
  | SessionClosed
  | SessionExpired
  | SessionLeaseLost;

/** The consistency a store can offer a concurrent writer. */
export type Consistency = "strong" | "eventual";

/** Default rows returned by a session page. */
export const DEFAULT_SESSION_PAGE_LIMIT = 100;
/** Hard cap so a caller cannot ask one page to materialize the whole store. */
export const MAX_SESSION_PAGE_LIMIT = 1_000;

/** A bounded session read or sweep. Cursors are opaque to callers. */
export interface SessionPageOptions {
  /** Maximum rows in this page. Clamped to 1..1000. Defaults to 100. */
  readonly limit?: number | undefined;
  /** The cursor returned by the previous page, passed back unchanged. */
  readonly cursor?: string | undefined;
}

export interface SessionPage {
  readonly sessions: ReadonlyArray<MessageSession>;
  /** Present when another page may exist. */
  readonly cursor?: string | undefined;
}

export interface SessionSweepPage {
  readonly removed: number;
  /** Present when another sweep page may exist. */
  readonly cursor?: string | undefined;
}

/** Clamps an untrusted page limit before it reaches a query. */
export const sessionPageLimit = (limit: number | undefined): number => {
  const requested =
    limit === undefined || !Number.isFinite(limit) ? DEFAULT_SESSION_PAGE_LIMIT : Math.trunc(limit);
  return Math.min(MAX_SESSION_PAGE_LIMIT, Math.max(1, requested));
};

/** The service shape of a message session store. */
export interface MessageSessionStoreShape {
  /**
   * `strong` stores provide compare-and-set; `eventual` stores (KV) do not and
   * must not be used for concurrent writers.
   */
  readonly consistency: Consistency;
  create(session: MessageSession): Effect.Effect<void, SessionStoreError | SessionAlreadyExists>;
  get(id: string): Effect.Effect<Option.Option<MessageSession>, SessionStoreError>;
  /**
   * Compares `expectedVersion`, applies `update`, bumps the version and
   * returns the stored record. The callback must not mutate the record.
   */
  update(
    id: string,
    expectedVersion: number,
    update: (session: MessageSession) => MessageSession,
    /**
     * When set, the version check and the lease check commit together.
     * A missing or foreign lease fails with `SessionLeaseLost` and does not write.
     */
    leaseOwner?: string,
  ): Effect.Effect<MessageSession, MutationError>;
  /** Stores the first state and marks the session active without bumping the version. */
  setState(
    id: string,
    expectedVersion: number,
    state: Renderer.State,
  ): Effect.Effect<MessageSession, MutationError>;
  /** Attaches the platform message without changing the interaction version. */
  attachMessage(
    id: string,
    message: SessionMessageRef,
  ): Effect.Effect<MessageSession, MutationError>;
  /** The session that owns a platform message, if one is known. */
  findByMessage(messageId: string): Effect.Effect<Option.Option<string>, SessionStoreError>;
  /** Marks a session closed. Closing a closed session is a no-op. */
  close(id: string): Effect.Effect<void, SessionStoreError | SessionNotFound>;
  /**
   * Removes one bounded page of closed and expired sessions, ordered by id.
   * Pass the returned cursor back until it is absent.
   */
  sweep(
    now: number,
    options?: SessionPageOptions,
  ): Effect.Effect<SessionSweepPage, SessionStoreError>;
  /**
   * One bounded page of sessions a restart could resume eagerly, ordered by
   * id. Pass the returned cursor back until it is absent.
   */
  listActive(options?: SessionPageOptions): Effect.Effect<SessionPage, SessionStoreError>;
  /**
   * Acquires a short lease for one writer. Returns `false` when another owner
   * holds an unexpired lease. Expired leases are taken over.
   */
  acquire(
    id: string,
    owner: string,
    ttlMs: number,
  ): Effect.Effect<boolean, SessionStoreError | SessionNotFound | SessionClosed | SessionExpired>;
  /** Extends an unexpired lease held by `owner`; `false` means it was lost. */
  renew(
    id: string,
    owner: string,
    ttlMs: number,
  ): Effect.Effect<boolean, SessionStoreError | SessionNotFound | SessionClosed | SessionExpired>;
  /** Releases a lease only if `owner` still holds it. */
  release(id: string, owner: string): Effect.Effect<void, SessionStoreError>;
}

/** The session store service. */
export class MessageSessionStore extends Context.Service<
  MessageSessionStore,
  MessageSessionStoreShape
>()("@arona/core/session/MessageSessionStore") {}

/** A short, URL-safe id for one rendered message. */
export const makeSessionId = (): string =>
  SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16).toLowerCase();

/** Longest session id the interaction codec can parse. */
export const MAX_INTERACTION_SESSION_ID = 64;
/** Longest interaction key the codec can parse. */
export const MAX_INTERACTION_KEY = 200;
const sessionIdPattern = new RegExp(`^[A-Za-z0-9_-]{1,${MAX_INTERACTION_SESSION_ID}}$`);

/**
 * Why a value cannot round-trip through `encodeInteractionId`, or `undefined`.
 *
 * `encode` used to accept anything while `parse` bounded every part, so a
 * session id or key outside the parse bounds produced an id that a click could
 * never route. Both sides now share this check.
 */
export const interactionIdError = (
  sessionId: string,
  version: number,
  key: string,
): string | undefined => {
  if (!sessionIdPattern.test(sessionId)) {
    return `Session id must be 1-${MAX_INTERACTION_SESSION_ID} URL-safe characters (A-Z, a-z, 0-9, _, -)`;
  }
  if (!Number.isSafeInteger(version) || version < 0) {
    return "Interaction version must be a non-negative safe integer";
  }
  if (key.length < 1 || key.length > MAX_INTERACTION_KEY) {
    return `Interaction key must be 1-${MAX_INTERACTION_KEY} characters`;
  }
  return undefined;
};

/**
 * Builds the id Arona sends to the platform for one interactive node.
 *
 * The session and version let a cold process find the record before it has
 * rendered anything. `key` stays the author's custom id, or `a<n>` for an
 * auto-assigned interactive node. Throws when the parts cannot be parsed back.
 */
export const encodeInteractionId = (sessionId: string, version: number, key: string): string => {
  const problem = interactionIdError(sessionId, version, key);
  if (problem !== undefined) throw new Error(problem);
  return `${INTERACTION_ID_PREFIX}.${sessionId}.${version.toString(36)}.${key}`;
};

/**
 * Bounded shape of an interaction id.
 *
 * The id is attacker-visible (it travels in message components) and arrives as
 * a custom id from the platform. Bounding each part keeps a forged id from
 * becoming an unbounded store key or a multi-megabyte regex match; the session
 * id is still only a routing key and is checked against the stored message.
 */
const interactionIdPattern = /^ar1\.([A-Za-z0-9_-]{1,64})\.([0-9a-z]{1,11})\.([\s\S]{1,200})$/;

/** Reads an Arona interaction id, or `undefined` for a foreign id. */
export const parseInteractionId = (
  value: string | null | undefined,
): InteractionIdParts | undefined => {
  if (typeof value !== "string") return undefined;
  const match = interactionIdPattern.exec(value);
  if (!match) return undefined;
  const sessionId = match[1];
  const versionText = match[2];
  const key = match[3];
  if (sessionId === undefined || versionText === undefined || key === undefined) return undefined;
  const version = Number.parseInt(versionText, 36);
  if (!Number.isSafeInteger(version) || version < 0) return undefined;
  return { sessionId, version, key };
};

export const storeError = (message: string, cause: unknown): SessionStoreError =>
  new SessionStoreError({
    message,
    cause,
    code: SessionErrorCode.store,
    repair: SessionRepair.store,
  });

/** A store that carries a strong consistency guarantee. */
export type StrongMessageSessionStore = MessageSessionStoreShape & {
  readonly consistency: "strong";
};

/** Whether the store can serialize concurrent writers. */
export const isStrongStore = (
  store: MessageSessionStoreShape,
): store is StrongMessageSessionStore => store.consistency === "strong";

/**
 * Narrows a store to one that supports the lease/CAS protocol.
 *
 * The lease path is typed against {@link StrongMessageSessionStore}, so a
 * direct caller with an eventual store gets a type error. This runtime check
 * covers stores read from the context, where the service type is wide.
 */
export const asStrongStore = (
  store: MessageSessionStoreShape,
): Effect.Effect<StrongMessageSessionStore, SessionStoreInconsistent> =>
  isStrongStore(store)
    ? Effect.succeed(store)
    : Effect.fail(
        new SessionStoreInconsistent({
          consistency: store.consistency,
          code: SessionErrorCode.inconsistentStore,
          repair: SessionRepair.inconsistentStore,
        }),
      );

/** Builds a session error with its code and repair hint. */
export const sessionNotFound = (id: string): SessionNotFound =>
  new SessionNotFound({
    id,
    code: SessionErrorCode.notFound,
    repair: SessionRepair.notFound,
  });

export const sessionConflict = (id: string, expected: number, actual: number): SessionConflict =>
  new SessionConflict({
    id,
    expected,
    actual,
    code: SessionErrorCode.conflict,
    repair: SessionRepair.conflict,
  });

export const sessionAlreadyExists = (id: string): SessionAlreadyExists =>
  new SessionAlreadyExists({
    id,
    code: SessionErrorCode.alreadyExists,
    repair: SessionRepair.alreadyExists,
  });

export const sessionClosed = (id: string): SessionClosed =>
  new SessionClosed({
    id,
    code: SessionErrorCode.closed,
    repair: SessionRepair.closed,
  });

export const sessionExpired = (id: string, expiresAt: number): SessionExpired =>
  new SessionExpired({
    id,
    expiresAt,
    code: SessionErrorCode.expired,
    repair: SessionRepair.expired,
  });

export const sessionLeaseLost = (id: string, owner: string): SessionLeaseLost =>
  new SessionLeaseLost({
    id,
    owner,
    code: SessionErrorCode.leaseLost,
    repair: SessionRepair.leaseLost,
  });

/** Uses Effect's DateTime module rather than the ambient `Date` clock. */
export const nowMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

/** Effect 4's `HashMap.get` returns an Option; stores use `undefined` holes. */
export const hget = <K, V>(map: HashMap.HashMap<K, V>, key: K): V | undefined =>
  Option.getOrUndefined(HashMap.get(map, key));

export const leaseStateOf = (lease: Lease | undefined): LeaseState =>
  lease === undefined ? LEASE_FREE : LeaseState.held({ owner: lease.owner, until: lease.until });

export const hasPlatformReason = (
  error: PlatformError.PlatformError,
  tag: PlatformError.SystemErrorTag,
): boolean =>
  Match.value(error.reason).pipe(
    Match.tag(tag, () => true),
    Match.orElse(() => false),
  );
