import {
  advanceError,
  advanceSession,
  checkSessionMutable,
  MessageSessionStore,
  nowMillis,
  SessionAdvance,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionMutation,
  SessionNotFound,
  SessionStoreError,
  sessionAlreadyExists,
  sessionClosed,
  sessionConflict,
  sessionExpired,
  sessionLeaseLost,
  sessionNotFound,
  sessionPageLimit,
  storeError,
  type MessageSession,
  type StrongMessageSessionStore,
} from "@arona/core";
import { Effect, Layer, Match, Option, Schema } from "effect";
import { decodeRecord, decodeRecordPage, encodeRecord, type SessionRecord } from "./record";
import {
  acquireScript,
  casScript,
  createScript,
  listActiveScript,
  releaseScript,
  renewScript,
  sweepScript,
} from "./scripts";

/** A driver failure while talking to Redis. Adapters map their errors here. */
export class RedisCommandError extends Schema.TaggedError<
  RedisCommandError,
  { readonly brand: unique symbol }
>()("RedisCommandError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Options for `SET`. `nx` makes the write conditional; `ttlMs` expires it. */
export interface RedisSetOptions {
  readonly nx?: boolean | undefined;
  readonly ttlMs?: number | undefined;
}

export interface RedisScanOptions {
  readonly match: string;
  readonly count: number;
}

export interface RedisScanPage {
  readonly cursor: string;
  readonly keys: ReadonlyArray<string>;
}

/**
 * The small Redis surface this store needs.
 *
 * Implement this with node-redis, ioredis, Upstash or any other client. The
 * important contract is `eval`: it must run the script atomically and return
 * the script's raw reply. Every Arona script returns one JSON string, so an
 * adapter only has to forward that string.
 */
export interface RedisLike {
  get(key: string): Effect.Effect<Option.Option<string>, RedisCommandError>;
  /** Returns `false` when `nx` prevented the write. */
  set(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Effect.Effect<boolean, RedisCommandError>;
  del(keys: ReadonlyArray<string>): Effect.Effect<number, RedisCommandError>;
  eval(
    script: string,
    keys: ReadonlyArray<string>,
    args: ReadonlyArray<string>,
  ): Effect.Effect<string, RedisCommandError>;
  scan(cursor: string, options: RedisScanOptions): Effect.Effect<RedisScanPage, RedisCommandError>;
}

/** The default key namespace. */
export const DEFAULT_KEY_PREFIX = "arona:";
/**
 * How long a logically expired record stays in Redis after `expiresAt`.
 *
 * The grace keeps an expired record observable (`get` returns it, mutations
 * report `SessionExpired`) until `sweep` removes it. Without the grace, Redis
 * would evict the key first and `get` would look like a missing session.
 */
export const DEFAULT_EXPIRY_GRACE_MS = 60_000;

export interface RedisStoreOptions {
  /** Key namespace. Use a hash tag such as `{arona}:` with Redis Cluster. */
  readonly keyPrefix?: string | undefined;
  /** Injected clock, for deterministic tests. */
  readonly clock?: (() => number) | undefined;
  /** Grace added to a session's Redis TTL. Defaults to one minute. */
  readonly expiryGraceMs?: number | undefined;
}

interface RedisKeys {
  readonly index: string;
  readonly sessionPrefix: string;
  readonly messagePrefix: string;
  readonly leasePrefix: string;
}

const keysFor = (keyPrefix: string): RedisKeys => ({
  index: `${keyPrefix}sessions`,
  sessionPrefix: `${keyPrefix}session:`,
  messagePrefix: `${keyPrefix}message:`,
  leasePrefix: `${keyPrefix}lease:`,
});

const CasReply = Schema.Struct({
  status: Schema.Literals(["ok", "missing", "conflict", "closed", "expired", "leaseLost", "retry"]),
  actual: Schema.optional(Schema.Finite),
  expiresAt: Schema.optional(Schema.Finite),
});
type CasReply = typeof CasReply.Type;

const CreateReply = Schema.Struct({
  status: Schema.Literals(["ok", "exists"]),
});
type CreateReply = typeof CreateReply.Type;

const LeaseReply = Schema.Struct({
  status: Schema.Literals(["ok", "held", "lost", "missing", "closed", "expired"]),
  expiresAt: Schema.optional(Schema.Finite),
});
type LeaseReply = typeof LeaseReply.Type;

const PageReply = Schema.Struct({
  sessions: Schema.String,
  cursor: Schema.String,
});
type PageReply = typeof PageReply.Type;

const SweepReply = Schema.Struct({
  removed: Schema.Finite,
  cursor: Schema.String,
});
type SweepReply = typeof SweepReply.Type;

const OkReply = Schema.Struct({
  status: Schema.Literal("ok"),
});
type OkReply = typeof OkReply.Type;

const decodeCasReply = (text: string): Effect.Effect<CasReply, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(CasReply))(text).pipe(
    Effect.mapError((cause) => storeError("Redis compare-and-set reply is invalid", cause)),
  );

const decodeCreateReply = (text: string): Effect.Effect<CreateReply, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(CreateReply))(text).pipe(
    Effect.mapError((cause) => storeError("Redis create reply is invalid", cause)),
  );

const decodeLeaseReply = (text: string): Effect.Effect<LeaseReply, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(LeaseReply))(text).pipe(
    Effect.mapError((cause) => storeError("Redis lease reply is invalid", cause)),
  );

const decodePageReply = (text: string): Effect.Effect<PageReply, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(PageReply))(text).pipe(
    Effect.mapError((cause) => storeError("Redis session page reply is invalid", cause)),
  );

const decodeSweepReply = (text: string): Effect.Effect<SweepReply, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(SweepReply))(text).pipe(
    Effect.mapError((cause) => storeError("Redis sweep reply is invalid", cause)),
  );

const decodeOkReply = (text: string): Effect.Effect<OkReply, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(OkReply))(text).pipe(
    Effect.mapError((cause) => storeError("Redis release reply is invalid", cause)),
  );

type StoreMutationError =
  | SessionStoreError
  | SessionNotFound
  | SessionConflict
  | SessionClosed
  | SessionExpired
  | SessionLeaseLost;

const CAS_ATTEMPTS = 16;

const ttlOf = (session: MessageSession, now: number, graceMs: number): number =>
  session.expiresAt === undefined ? 0 : Math.max(1, Math.ceil(session.expiresAt + graceMs - now));

const messageIdOf = (session: MessageSession): string => session.message?.id ?? "";

/**
 * A Redis-backed store with atomic compare-and-set and writer leases.
 *
 * All state transitions are computed by `@arona/core`'s `advanceSession` and
 * committed by one Lua script that checks the record revision, the optional
 * session version and the optional lease in the same step.
 */
export const make = (
  client: RedisLike,
  options: RedisStoreOptions = {},
): StrongMessageSessionStore => {
  const keys = keysFor(options.keyPrefix ?? DEFAULT_KEY_PREFIX);
  const clock = options.clock ?? nowMillis;
  const requestedGrace = options.expiryGraceMs ?? DEFAULT_EXPIRY_GRACE_MS;
  const graceMs = Number.isFinite(requestedGrace)
    ? Math.max(0, requestedGrace)
    : DEFAULT_EXPIRY_GRACE_MS;

  const sessionKey = (id: string): string => `${keys.sessionPrefix}${id}`;
  const messageKey = (id: string): string => `${keys.messagePrefix}${id}`;
  const leaseKey = (id: string): string => `${keys.leasePrefix}${id}`;

  const redisError =
    (operation: string) =>
    (cause: RedisCommandError): SessionStoreError =>
      storeError(`Redis ${operation} failed`, cause);

  const evaluate = (
    script: string,
    scriptKeys: ReadonlyArray<string>,
    args: ReadonlyArray<string>,
    operation: string,
  ): Effect.Effect<string, SessionStoreError> =>
    client.eval(script, scriptKeys, args).pipe(Effect.mapError(redisError(operation)));

  const getRecord = (id: string): Effect.Effect<Option.Option<SessionRecord>, SessionStoreError> =>
    client.get(sessionKey(id)).pipe(
      Effect.mapError(redisError(`get ${id}`)),
      Effect.flatMap((found) =>
        Option.isNone(found) ? Effect.succeedNone : decodeRecord(found.value).pipe(Effect.asSome),
      ),
    );

  const cas = (
    id: string,
    previous: SessionRecord,
    expectedVersion: number | undefined,
    next: MessageSession,
    now: number,
    leaseOwner: string | undefined,
    guarded = true,
  ): Effect.Effect<CasReply, SessionStoreError> =>
    Effect.gen(function* () {
      const record: SessionRecord = { rev: previous.rev + 1, session: next };
      const json = yield* encodeRecord(record);
      return yield* evaluate(
        casScript,
        [sessionKey(id), leaseKey(id)],
        [
          String(previous.rev),
          expectedVersion === undefined ? "" : String(expectedVersion),
          json,
          String(now),
          leaseOwner ?? "",
          String(ttlOf(next, now, graceMs)),
          keys.messagePrefix,
          messageIdOf(previous.session),
          messageIdOf(next),
          guarded ? "1" : "0",
        ],
        `compare-and-set ${id}`,
      ).pipe(Effect.flatMap(decodeCasReply));
    });

  const settle = (
    id: string,
    expectedVersion: number | undefined,
    reply: CasReply,
    leaseOwner: string | undefined,
    now: number,
  ): Effect.Effect<boolean, StoreMutationError> =>
    Match.value(reply.status).pipe(
      Match.when("ok", () => Effect.succeed(true)),
      Match.when("retry", () => Effect.succeed(false)),
      Match.when("missing", () => Effect.fail(sessionNotFound(id))),
      Match.when("conflict", () =>
        Effect.fail(sessionConflict(id, expectedVersion ?? 0, reply.actual ?? 0)),
      ),
      Match.when("closed", () => Effect.fail(sessionClosed(id))),
      Match.when("expired", () => Effect.fail(sessionExpired(id, reply.expiresAt ?? now))),
      Match.when("leaseLost", () => Effect.fail(sessionLeaseLost(id, leaseOwner ?? ""))),
      Match.exhaustive,
    );

  const leaseOutcome = (
    id: string,
    reply: LeaseReply,
    now: number,
  ): Effect.Effect<boolean, SessionStoreError | SessionNotFound | SessionClosed | SessionExpired> =>
    Match.value(reply.status).pipe(
      Match.when("ok", () => Effect.succeed(true)),
      Match.whenOr("held", "lost", () => Effect.succeed(false)),
      Match.when("missing", () => Effect.fail(sessionNotFound(id))),
      Match.when("closed", () => Effect.fail(sessionClosed(id))),
      Match.when("expired", () => Effect.fail(sessionExpired(id, reply.expiresAt ?? now))),
      Match.exhaustive,
    );

  const exhausted = (operation: string): SessionStoreError =>
    storeError(
      `Redis ${operation} did not commit after ${CAS_ATTEMPTS} compare-and-set attempts`,
      new Error("Redis compare-and-set retry limit reached"),
    );

  return {
    consistency: "strong",

    create: (session) =>
      Effect.gen(function* () {
        const now = clock();
        const json = yield* encodeRecord({ rev: 0, session });
        const reply = yield* evaluate(
          createScript,
          [sessionKey(session.id), keys.index],
          [
            session.id,
            json,
            String(ttlOf(session, now, graceMs)),
            keys.messagePrefix,
            messageIdOf(session),
          ],
          `create ${session.id}`,
        ).pipe(Effect.flatMap(decodeCreateReply));
        if (reply.status === "exists") {
          return yield* sessionAlreadyExists(session.id);
        }
      }),

    get: (id) => getRecord(id).pipe(Effect.map(Option.map((record) => record.session))),

    update: (id, expectedVersion, update, leaseOwner) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
          const now = clock();
          const found = yield* getRecord(id);
          if (Option.isNone(found)) return yield* sessionNotFound(id);
          const current = found.value.session;
          const blocked = checkSessionMutable(current, now);
          if (blocked !== undefined) return yield* blocked;
          // Leased updates let the CAS script decide: it checks the lease
          // before the version, so a foreign lease reports SessionLeaseLost.
          if (leaseOwner === undefined && current.version !== expectedVersion) {
            return yield* sessionConflict(id, expectedVersion, current.version);
          }
          const advanced = advanceSession(current, SessionMutation.update({ now, update }));
          if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
          const reply = yield* cas(
            id,
            found.value,
            expectedVersion,
            advanced.session,
            now,
            leaseOwner,
          );
          const committed = yield* settle(id, expectedVersion, reply, leaseOwner, now);
          if (committed) return advanced.session;
        }
        return yield* exhausted(`update ${id}`);
      }),

    setState: (id, expectedVersion, state) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
          const now = clock();
          const found = yield* getRecord(id);
          if (Option.isNone(found)) return yield* sessionNotFound(id);
          const current = found.value.session;
          const blocked = checkSessionMutable(current, now);
          if (blocked !== undefined) return yield* blocked;
          if (current.version !== expectedVersion) {
            return yield* sessionConflict(id, expectedVersion, current.version);
          }
          const advanced = advanceSession(current, SessionMutation.setState({ now, state }));
          if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
          const reply = yield* cas(
            id,
            found.value,
            expectedVersion,
            advanced.session,
            now,
            undefined,
          );
          const committed = yield* settle(id, expectedVersion, reply, undefined, now);
          if (committed) return advanced.session;
        }
        return yield* exhausted(`setState ${id}`);
      }),

    attachMessage: (id, message) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
          const now = clock();
          const found = yield* getRecord(id);
          if (Option.isNone(found)) return yield* sessionNotFound(id);
          const advanced = advanceSession(
            found.value.session,
            SessionMutation.attachMessage({ now, message }),
          );
          if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
          const reply = yield* cas(id, found.value, undefined, advanced.session, now, undefined);
          const committed = yield* settle(id, undefined, reply, undefined, now);
          if (committed) return advanced.session;
        }
        return yield* exhausted(`attachMessage ${id}`);
      }),

    findByMessage: (messageId) =>
      client
        .get(messageKey(messageId))
        .pipe(Effect.mapError(redisError(`findByMessage ${messageId}`))),

    close: (id) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
          const now = clock();
          const found = yield* getRecord(id);
          if (Option.isNone(found)) return yield* sessionNotFound(id);
          if (found.value.session.status === "closed") return;
          const advanced = advanceSession(found.value.session, SessionMutation.close({ now }));
          if (!SessionAdvance.$is("ok")(advanced)) return;
          const reply = yield* cas(
            id,
            found.value,
            undefined,
            advanced.session,
            now,
            undefined,
            false,
          );
          if (reply.status === "ok" || reply.status === "closed") return;
          if (reply.status === "retry") continue;
          if (reply.status === "missing") return yield* sessionNotFound(id);
          return yield* storeError(
            `Redis close ${id} returned ${reply.status}`,
            new Error("Unexpected Redis close reply"),
          );
        }
        return yield* exhausted(`close ${id}`);
      }),

    sweep: (now, pageOptions = {}) =>
      Effect.gen(function* () {
        const limit = sessionPageLimit(pageOptions.limit);
        const reply = yield* evaluate(
          sweepScript,
          [keys.index],
          [
            pageOptions.cursor ?? "",
            String(limit),
            String(now),
            keys.sessionPrefix,
            keys.messagePrefix,
            keys.leasePrefix,
          ],
          "sweep",
        ).pipe(Effect.flatMap(decodeSweepReply));
        return {
          removed: reply.removed,
          ...(reply.cursor === "" ? {} : { cursor: reply.cursor }),
        };
      }),

    listActive: (pageOptions = {}) =>
      Effect.gen(function* () {
        const limit = sessionPageLimit(pageOptions.limit);
        const reply = yield* evaluate(
          listActiveScript,
          [keys.index],
          [pageOptions.cursor ?? "", String(limit), String(clock()), keys.sessionPrefix],
          "listActive",
        ).pipe(Effect.flatMap(decodePageReply));
        const records = yield* decodeRecordPage(reply.sessions);
        return {
          sessions: records.map((record) => record.session),
          ...(reply.cursor === "" ? {} : { cursor: reply.cursor }),
        };
      }),

    acquire: (id, owner, ttlMs) =>
      Effect.gen(function* () {
        const now = clock();
        const reply = yield* evaluate(
          acquireScript,
          [sessionKey(id), leaseKey(id)],
          [owner, String(ttlMs), String(now)],
          `acquire ${id}`,
        ).pipe(Effect.flatMap(decodeLeaseReply));
        return yield* leaseOutcome(id, reply, now);
      }),

    renew: (id, owner, ttlMs) =>
      Effect.gen(function* () {
        const now = clock();
        const reply = yield* evaluate(
          renewScript,
          [sessionKey(id), leaseKey(id)],
          [owner, String(ttlMs), String(now)],
          `renew ${id}`,
        ).pipe(Effect.flatMap(decodeLeaseReply));
        return yield* leaseOutcome(id, reply, now);
      }),

    release: (id, owner) =>
      evaluate(releaseScript, [leaseKey(id)], [owner], `release ${id}`).pipe(
        Effect.flatMap(decodeOkReply),
        Effect.asVoid,
      ),
  };
};

/** Provides a `MessageSessionStore` for an already-connected Redis client. */
export const layer = (
  client: RedisLike,
  options: RedisStoreOptions = {},
): Layer.Layer<MessageSessionStore> => Layer.sync(MessageSessionStore, () => make(client, options));
