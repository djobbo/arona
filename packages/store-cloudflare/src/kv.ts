import {
  advanceError,
  advanceSession,
  checkSessionMutable,
  MessageSessionSchema,
  MessageSessionStore,
  type MessageSession,
  type MessageSessionStoreShape,
  SessionAdvance,
  SessionAlreadyExists,
  SessionConflict,
  SessionMutation,
  SessionLeaseLost,
  SessionNotFound,
  SessionStoreError,
  sessionPageLimit,
} from "@arona/core";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import type { KVNamespaceLike } from "./types";

const SESSION_PREFIX = "arona:session:";
const MESSAGE_PREFIX = "arona:message:";
const LEASE_PREFIX = "arona:lease:";

const sessionKey = (id: string): string => `${SESSION_PREFIX}${id}`;
const messageKey = (id: string): string => `${MESSAGE_PREFIX}${id}`;
const leaseKey = (id: string): string => `${LEASE_PREFIX}${id}`;

interface Lease {
  readonly owner: string;
  readonly until: number;
}

const fail = (message: string, cause: unknown): SessionStoreError =>
  new SessionStoreError({ message, cause });

const readKey = (
  kv: KVNamespaceLike,
  key: string,
  label: string,
): Effect.Effect<Option.Option<MessageSession>, SessionStoreError> =>
  Effect.tryPromise({
    try: () => kv.get<unknown>(key, "json"),
    catch: (cause) => fail(`KV read failed for ${label}`, cause),
  }).pipe(
    Effect.flatMap((value) =>
      value === null
        ? Effect.succeedNone
        : Schema.decodeUnknownEffect(MessageSessionSchema)(value).pipe(
            Effect.asSome,
            Effect.mapError((cause) => fail(`KV ${label} is invalid`, cause)),
          ),
    ),
  );

const read = (
  kv: KVNamespaceLike,
  id: string,
): Effect.Effect<Option.Option<MessageSession>, SessionStoreError> =>
  readKey(kv, sessionKey(id), `session ${id}`);

const listPage = (
  kv: KVNamespaceLike,
  options: { readonly limit: number; readonly cursor?: string | undefined },
) =>
  Effect.tryPromise({
    try: () =>
      kv.list({
        prefix: SESSION_PREFIX,
        limit: options.limit,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      }),
    catch: (cause) => fail("KV list failed", cause),
  });

const nowMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

const put = (
  kv: KVNamespaceLike,
  session: MessageSession,
  clock: () => number,
): Effect.Effect<void, SessionStoreError> =>
  Effect.tryPromise({
    try: () => {
      const options =
        session.expiresAt === undefined
          ? undefined
          : {
              // KV's minimum is 60 seconds. The stored timestamp is still
              // checked by the store, so this is only a cleanup hint.
              expirationTtl: Math.max(60, Math.ceil((session.expiresAt - clock()) / 1000)),
            };
      return kv.put(sessionKey(session.id), JSON.stringify(session), options);
    },
    catch: (cause) => fail(`KV write failed for session ${session.id}`, cause),
  });

const writeMessageIndex = (
  kv: KVNamespaceLike,
  session: MessageSession,
): Effect.Effect<void, SessionStoreError> =>
  session.message === undefined
    ? Effect.void
    : Effect.tryPromise({
        try: () => kv.put(messageKey(session.message!.id), session.id),
        catch: (cause) => fail(`KV message index failed for ${session.message!.id}`, cause),
      });

const deleteMessageIndex = (
  kv: KVNamespaceLike,
  messageId: string,
): Effect.Effect<void, SessionStoreError> =>
  Effect.tryPromise({
    try: () => kv.delete(messageKey(messageId)),
    catch: (cause) => fail(`KV message index delete failed for ${messageId}`, cause),
  });

const readLease = (
  kv: KVNamespaceLike,
  id: string,
): Effect.Effect<Lease | undefined, SessionStoreError> =>
  Effect.tryPromise({
    try: async () => (await kv.get<Lease>(leaseKey(id), "json")) ?? undefined,
    catch: (cause) => fail(`KV lease read failed for ${id}`, cause),
  });

const writeLease = (
  kv: KVNamespaceLike,
  id: string,
  lease: Lease,
): Effect.Effect<void, SessionStoreError> =>
  Effect.tryPromise({
    try: () => kv.put(leaseKey(id), JSON.stringify(lease)),
    catch: (cause) => fail(`KV lease write failed for ${id}`, cause),
  });

const writeSession = (
  kv: KVNamespaceLike,
  session: MessageSession,
  clock: () => number,
): Effect.Effect<void, SessionStoreError> =>
  put(kv, session, clock).pipe(Effect.andThen(writeMessageIndex(kv, session)));

/**
 * A KV-backed session store.
 *
 * **KV is eventually consistent and has no atomic compare-and-set.** This
 * implementation checks the version before writing, so it is suitable for a
 * single writer or a low-concurrency bot, but two workers can both read the
 * same version and overwrite each other. Use `layerD1` when correctness under
 * concurrency matters.
 */
export const kvSessionStore = (
  kv: KVNamespaceLike,
  clock: () => number = nowMillis,
): MessageSessionStoreShape => ({
  create: (session) =>
    Effect.gen(function* () {
      const existing = yield* read(kv, session.id);
      if (Option.isSome(existing)) {
        return yield* new SessionAlreadyExists({ id: session.id });
      }
      yield* writeSession(kv, session, clock);
    }),

  get: (id) => read(kv, id),

  update: (id, expectedVersion, update, leaseOwner) =>
    Effect.gen(function* () {
      const now = clock();
      const found = yield* read(kv, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const current = found.value;
      const blocked = checkSessionMutable(current, now);
      if (blocked !== undefined) return yield* blocked;
      if (current.version !== expectedVersion) {
        return yield* new SessionConflict({
          id,
          expected: expectedVersion,
          actual: current.version,
        });
      }
      if (leaseOwner !== undefined) {
        const held = yield* readLease(kv, id);
        if (held === undefined || held.owner !== leaseOwner || held.until <= now) {
          return yield* new SessionLeaseLost({ id, owner: leaseOwner });
        }
      }
      const advanced = advanceSession(current, SessionMutation.update({ now, update }));
      if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
      yield* writeSession(kv, advanced.session, clock);
      return advanced.session;
    }),

  setState: (id, expectedVersion, state) =>
    Effect.gen(function* () {
      const found = yield* read(kv, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const current = found.value;
      const blocked = checkSessionMutable(current, clock());
      if (blocked !== undefined) return yield* blocked;
      if (current.version !== expectedVersion) {
        return yield* new SessionConflict({
          id,
          expected: expectedVersion,
          actual: current.version,
        });
      }
      const advanced = advanceSession(current, SessionMutation.setState({ now: clock(), state }));
      if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
      yield* writeSession(kv, advanced.session, clock);
      return advanced.session;
    }),

  attachMessage: (id, message) =>
    Effect.gen(function* () {
      const found = yield* read(kv, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const current = found.value;
      const blocked = checkSessionMutable(current, clock());
      if (blocked !== undefined) return yield* blocked;
      const advanced = advanceSession(
        current,
        SessionMutation.attachMessage({ now: clock(), message }),
      );
      if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
      const previous = current.message?.id;
      yield* writeSession(kv, advanced.session, clock);
      if (previous !== undefined && previous !== message.id) {
        yield* deleteMessageIndex(kv, previous);
      }
      return advanced.session;
    }),

  findByMessage: (messageId) =>
    Effect.tryPromise({
      try: async () => {
        const id = await kv.get<string>(messageKey(messageId), "text");
        return Option.fromNullishOr(id ?? undefined);
      },
      catch: (cause) => fail(`KV message lookup failed for ${messageId}`, cause),
    }),

  close: (id) =>
    Effect.gen(function* () {
      const found = yield* read(kv, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const advanced = advanceSession(found.value, SessionMutation.close({ now: clock() }));
      if (!SessionAdvance.$is("ok")(advanced))
        return yield* Effect.die(new Error(`close(${id}) cannot fail`));
      // Keep the message index until sweep, matching the other stores: a late
      // interaction can still find the record and observe that it is closed.
      yield* put(kv, advanced.session, clock);
    }),

  sweep: (now, options = {}) =>
    Effect.gen(function* () {
      const limit = sessionPageLimit(options.limit);
      const page = yield* listPage(kv, {
        limit,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      });
      let removed = 0;

      for (const key of page.keys) {
        const found = yield* readKey(kv, key.name, key.name);
        if (Option.isNone(found)) continue;
        const session = found.value;
        const expired = session.expiresAt !== undefined && session.expiresAt <= now;
        if (session.status !== "closed" && !expired) continue;

        yield* Effect.tryPromise({
          try: () => kv.delete(sessionKey(session.id)),
          catch: (cause) => fail(`KV delete failed for session ${session.id}`, cause),
        });
        if (session.message !== undefined) {
          yield* deleteMessageIndex(kv, session.message.id);
        }
        yield* Effect.tryPromise({
          try: () => kv.delete(leaseKey(session.id)),
          catch: (cause) => fail(`KV lease delete failed for ${session.id}`, cause),
        });
        removed += 1;
      }

      return {
        removed,
        ...(page.list_complete ? {} : page.cursor === undefined ? {} : { cursor: page.cursor }),
      };
    }),

  listActive: (options = {}) =>
    Effect.gen(function* () {
      const limit = sessionPageLimit(options.limit);
      const now = clock();
      const page = yield* listPage(kv, {
        limit,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      });
      const sessions: Array<MessageSession> = [];

      for (const key of page.keys) {
        const found = yield* readKey(kv, key.name, key.name);
        if (Option.isNone(found)) continue;
        const session = found.value;
        if (
          session.status !== "closed" &&
          (session.expiresAt === undefined || session.expiresAt > now)
        ) {
          sessions.push(session);
        }
      }

      return {
        sessions,
        ...(page.list_complete ? {} : page.cursor === undefined ? {} : { cursor: page.cursor }),
      };
    }),

  acquire: (id, owner, ttlMs) =>
    Effect.gen(function* () {
      const session = yield* read(kv, id);
      if (Option.isNone(session)) return yield* new SessionNotFound({ id });
      const now = clock();
      const blocked = checkSessionMutable(session.value, now);
      if (blocked !== undefined) return yield* blocked;
      const held = yield* readLease(kv, id);
      if (held !== undefined && held.until > now && held.owner !== owner) return false;
      yield* writeLease(kv, id, { owner, until: now + ttlMs });
      return true;
    }),

  renew: (id, owner, ttlMs) =>
    Effect.gen(function* () {
      const session = yield* read(kv, id);
      if (Option.isNone(session)) return yield* new SessionNotFound({ id });
      const now = clock();
      const blocked = checkSessionMutable(session.value, now);
      if (blocked !== undefined) return yield* blocked;
      const held = yield* readLease(kv, id);
      if (held?.owner !== owner || held.until <= now) return false;
      yield* writeLease(kv, id, { owner, until: now + ttlMs });
      return true;
    }),

  release: (id, owner) =>
    Effect.gen(function* () {
      const held = yield* readLease(kv, id);
      if (held?.owner !== owner) return;
      yield* Effect.tryPromise({
        try: () => kv.delete(leaseKey(id)),
        catch: (cause) => fail(`KV lease delete failed for ${id}`, cause),
      });
    }),
});

/** A KV-backed store. Prefer D1 under concurrent traffic. */
export const layerKv = (
  kv: KVNamespaceLike,
  options: { readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore> =>
  Layer.sync(MessageSessionStore, () => kvSessionStore(kv, options.clock ?? nowMillis));

/** The canonical KV namespace layer. */
export const layer = layerKv;

/** A caller-owned KV binding layer. */
export const layerFrom = layerKv;
