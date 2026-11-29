import type { Renderer } from "@effect/ui";
import { Context, Data, Effect, FileSystem, HashMap, Layer, Option, Path, Ref } from "effect";
import { SecureRandom } from "effect/crypto";
import type { FileSystem as FileSystemService } from "effect/FileSystem";
import type { Path as PathService } from "effect/Path";
import {
  LEASE_FREE,
  isExpired,
  leaseTransition,
  type Lease,
  type LeaseState,
  type SessionStatus,
} from "./state-machine";

/** Backwards-compatible name for the stored session status. */
export type MessageSessionStatus = SessionStatus;

/** The prefix that marks an Arona interaction id. */
export const INTERACTION_ID_PREFIX = "ar1";
/** Discord rejects a `custom_id` longer than this. */
export const MAX_INTERACTION_ID_LENGTH = 100;

/** Where a resumed message lives on the platform. */
export interface SessionMessageRef {
  readonly id: string;
  readonly channelId?: string | undefined;
  readonly guildId?: string | undefined;
}

/**
 * Everything needed to rebuild one rendered message in another process.
 *
 * `state` is the encoded Effect UI model tree from `Root.snapshot`. `props`
 * is caller-encoded and must be serialisable when the store is durable.
 */
export interface MessageSession {
  readonly id: string;
  /** The state version the message on the platform shows. Bumped per interaction. */
  readonly version: number;
  readonly status: SessionStatus;
  /** Registered component key, resolved by the platform integration. */
  readonly component: string;
  /** Application build fingerprint. Empty means "do not check". */
  readonly build: string;
  readonly props: unknown;
  readonly state: Renderer.State | undefined;
  readonly message?: SessionMessageRef | undefined;
  readonly ephemeral: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number | undefined;
  readonly lastInteractionId?: string | undefined;
}

/** The session pieces encoded in every generated interaction id. */
export interface InteractionIdParts {
  readonly sessionId: string;
  readonly version: number;
  /** The node's own key: an auto ordinal or the author's custom id. */
  readonly key: string;
}

/** A store could not complete an operation. */
export class SessionStoreError extends Data.TaggedError("SessionStoreError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** A session id was not found. */
export class SessionNotFound extends Data.TaggedError("SessionNotFound")<{
  readonly id: string;
}> {}

/** The caller's expected version is not the stored version. */
export class SessionConflict extends Data.TaggedError("SessionConflict")<{
  readonly id: string;
  readonly expected: number;
  readonly actual: number;
}> {}

/** A new session reused an existing id. */
export class SessionAlreadyExists extends Data.TaggedError("SessionAlreadyExists")<{
  readonly id: string;
}> {}

/** The session is closed and rejects mutations. */
export class SessionClosed extends Data.TaggedError("SessionClosed")<{
  readonly id: string;
}> {}

/** The session has expired but `sweep` has not removed it yet. */
export class SessionExpired extends Data.TaggedError("SessionExpired")<{
  readonly id: string;
  readonly expiresAt: number;
}> {}

/** The interaction lost its writer lease before it could store state. */
export class SessionLeaseLost extends Data.TaggedError("SessionLeaseLost")<{
  readonly id: string;
  readonly owner: string;
}> {}

type MutationError =
  | SessionStoreError
  | SessionNotFound
  | SessionConflict
  | SessionClosed
  | SessionExpired;

/** The service shape of a message session store. */
export interface MessageSessionStoreShape {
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
  /** Removes closed and expired sessions. Returns how many were removed. */
  sweep(now: number): Effect.Effect<number, SessionStoreError>;
  /** Sessions a restart could resume eagerly. */
  readonly listActive: Effect.Effect<ReadonlyArray<MessageSession>, SessionStoreError>;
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
>()("@arona/core/MessageSessionStore") {}

/** A short, URL-safe id for one rendered message. */
export const makeSessionId = (): string =>
  SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16).toLowerCase();

/**
 * Builds the id Arona sends as a Discord `custom_id`.
 *
 * The session and version let a cold process find the record before it has
 * rendered anything. `key` stays the author's custom id, or `a<n>` for an
 * auto-assigned interactive node.
 */
export const encodeInteractionId = (sessionId: string, version: number, key: string): string =>
  `${INTERACTION_ID_PREFIX}.${sessionId}.${version.toString(36)}.${key}`;

const interactionIdPattern = /^ar1\.([A-Za-z0-9_-]+)\.([0-9a-z]+)\.(.+)$/s;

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

const storeError = (message: string, cause: unknown): SessionStoreError =>
  new SessionStoreError({ message, cause });

/** Effect 4's `HashMap.get` returns an Option; stores use `undefined` holes. */
const hget = <K, V>(map: HashMap.HashMap<K, V>, key: K): V | undefined =>
  Option.getOrUndefined(HashMap.get(map, key));

const leaseStateOf = (lease: Lease | undefined): LeaseState =>
  lease === undefined ? LEASE_FREE : { _tag: "held", owner: lease.owner, until: lease.until };

/**
 * Guard every mutation through the explicit session machine.
 *
 * Returns `undefined` when the event is legal, otherwise the tagged error the
 * store should fail with. `sweep` is the only event that accepts an expired
 * record, because its job is to remove it.
 */
export const checkSessionMutable = (
  session: MessageSession,
  now: number,
): SessionClosed | SessionExpired | undefined => {
  // Closed wins over expired: a closed record is terminal, and the error
  // should not change just because the clock passed `expiresAt`.
  if (session.status === "closed") return new SessionClosed({ id: session.id });
  if (isExpired(session, now)) {
    return new SessionExpired({ id: session.id, expiresAt: session.expiresAt! });
  }
  return undefined;
};

const isActive = (session: MessageSession, now: number): boolean =>
  session.status !== "closed" && !isExpired(session, now);

/** A store mutation, with the timestamp chosen by the caller. */
export type SessionMutation =
  | {
      readonly type: "update";
      readonly now: number;
      readonly update: (current: MessageSession) => MessageSession;
    }
  | { readonly type: "setState"; readonly now: number; readonly state: Renderer.State }
  | { readonly type: "attachMessage"; readonly now: number; readonly message: SessionMessageRef }
  | { readonly type: "close"; readonly now: number };

export type SessionAdvance =
  | { readonly _tag: "ok"; readonly session: MessageSession }
  | { readonly _tag: "closed" }
  | { readonly _tag: "expired"; readonly expiresAt: number };

/**
 * The single implementation of a session transition.
 *
 * Every store computes its next record through this function, so version
 * bumps, the pending→active move, timestamps and the closed/expired guards
 * cannot drift between memory, file, D1 and KV.
 */
export const advanceSession = (
  current: MessageSession,
  mutation: SessionMutation,
): SessionAdvance => {
  if (mutation.type === "close") {
    if (current.status === "closed") return { _tag: "ok", session: current };
    return {
      _tag: "ok",
      session: {
        ...current,
        status: "closed",
        version: current.version + 1,
        updatedAt: mutation.now,
      },
    };
  }

  const blocked = checkSessionMutable(current, mutation.now);
  if (blocked !== undefined) {
    return blocked._tag === "SessionClosed"
      ? { _tag: "closed" }
      : { _tag: "expired", expiresAt: blocked.expiresAt };
  }

  switch (mutation.type) {
    case "update":
      return {
        _tag: "ok",
        session: {
          ...mutation.update(current),
          id: current.id,
          status: "active",
          createdAt: current.createdAt,
          version: current.version + 1,
          updatedAt: mutation.now,
        },
      };
    case "setState":
      return {
        _tag: "ok",
        session: {
          ...current,
          status: "active",
          state: mutation.state,
          updatedAt: mutation.now,
        },
      };
    case "attachMessage":
      return {
        _tag: "ok",
        session: { ...current, message: mutation.message, updatedAt: mutation.now },
      };
  }
};

/** Converts an `advanceSession` failure into the store's tagged error. */
export const advanceError = (
  id: string,
  advance: Exclude<SessionAdvance, { _tag: "ok" }>,
): SessionClosed | SessionExpired =>
  advance._tag === "closed"
    ? new SessionClosed({ id })
    : new SessionExpired({ id, expiresAt: advance.expiresAt });

/* -------------------------------------------------------------------------- */
/* Memory                                                                     */
/* -------------------------------------------------------------------------- */

type MutationOutcome =
  | { readonly _tag: "ok"; readonly value: MessageSession }
  | { readonly _tag: "missing" }
  | { readonly _tag: "conflict"; readonly actual: number }
  | { readonly _tag: "closed" }
  | { readonly _tag: "expired"; readonly expiresAt: number };

interface MemoryState {
  readonly sessions: HashMap.HashMap<string, MessageSession>;
  readonly byMessage: HashMap.HashMap<string, string>;
  readonly leases: HashMap.HashMap<string, Lease>;
}

type LeaseOutcome =
  | { readonly _tag: "lease"; readonly ok: boolean }
  | { readonly _tag: "missing" }
  | { readonly _tag: "closed" }
  | { readonly _tag: "expired"; readonly expiresAt: number };

const emptyMemory = (): MemoryState => ({
  sessions: HashMap.empty(),
  byMessage: HashMap.empty(),
  leases: HashMap.empty(),
});

/** Rebuilds the message index for one session. Shared by every write path. */
const reindex = (
  index: HashMap.HashMap<string, string>,
  previous: MessageSession | undefined,
  next: MessageSession,
): HashMap.HashMap<string, string> => {
  let out = index;
  const previousMessage = previous?.message?.id;
  const nextMessage = next.message?.id;
  if (previousMessage !== undefined && previousMessage !== nextMessage) {
    out = HashMap.remove(out, previousMessage);
  }
  if (nextMessage !== undefined) out = HashMap.set(out, nextMessage, next.id);
  return out;
};

const outcomeError = (
  id: string,
  expected: number,
  outcome: MutationOutcome,
): undefined | MutationError => {
  switch (outcome._tag) {
    case "ok":
      return undefined;
    case "missing":
      return new SessionNotFound({ id });
    case "conflict":
      return new SessionConflict({ id, expected, actual: outcome.actual });
    case "closed":
      return new SessionClosed({ id });
    case "expired":
      return new SessionExpired({ id, expiresAt: outcome.expiresAt });
  }
};

const memoryStore = (clock: () => number = Date.now): Effect.Effect<MessageSessionStoreShape> =>
  Effect.gen(function* () {
    const ref = yield* Ref.make<MemoryState>(emptyMemory());

    const write = (
      id: string,
      expectedVersion: number,
      update: (current: MessageSession) => MessageSession,
      event: "interactionStored" | "stateStored",
    ): Effect.Effect<MessageSession, MutationError> =>
      Effect.gen(function* () {
        const now = clock();
        const outcome = yield* Ref.modify(ref, (state): readonly [MutationOutcome, MemoryState] => {
          const current = hget(state.sessions, id);
          if (current === undefined) return [{ _tag: "missing" }, state];
          const blocked = checkSessionMutable(current, now);
          if (blocked !== undefined) {
            return [
              blocked._tag === "SessionClosed"
                ? { _tag: "closed" }
                : { _tag: "expired", expiresAt: blocked.expiresAt },
              state,
            ];
          }
          if (current.version !== expectedVersion) {
            return [{ _tag: "conflict", actual: current.version }, state];
          }
          const advanced = advanceSession(
            current,
            event === "interactionStored"
              ? { type: "update", now, update }
              : {
                  type: "setState",
                  now,
                  state: update(current).state as Renderer.State,
                },
          );
          if (advanced._tag === "closed") return [{ _tag: "closed" }, state];
          if (advanced._tag === "expired") {
            return [{ _tag: "expired", expiresAt: advanced.expiresAt }, state];
          }
          const next = advanced.session;
          return [
            { _tag: "ok", value: next },
            {
              ...state,
              sessions: HashMap.set(state.sessions, id, next),
              byMessage: reindex(state.byMessage, current, next),
            },
          ];
        });
        if (outcome._tag === "ok") return outcome.value;
        return yield* outcomeError(id, expectedVersion, outcome)!;
      });

    const lease = (
      id: string,
      event: Parameters<typeof leaseTransition>[1],
    ): Effect.Effect<
      boolean,
      SessionStoreError | SessionNotFound | SessionClosed | SessionExpired
    > =>
      Effect.gen(function* () {
        const now = clock();
        const outcome = yield* Ref.modify(ref, (state): readonly [LeaseOutcome, MemoryState] => {
          const session = hget(state.sessions, id);
          if (session === undefined) return [{ _tag: "missing" } as const, state];
          if (session.status === "closed") return [{ _tag: "closed" } as const, state];
          if (isExpired(session, now)) {
            return [{ _tag: "expired", expiresAt: session.expiresAt ?? now } as const, state];
          }
          const current = leaseStateOf(hget(state.leases, id));
          const result = leaseTransition(current, event);
          return [
            { _tag: "lease", ok: result.ok } as const,
            result.changed && result.state._tag === "held"
              ? { ...state, leases: HashMap.set(state.leases, id, result.state) }
              : state,
          ];
        });
        switch (outcome._tag) {
          case "lease":
            return outcome.ok;
          case "missing":
            return yield* new SessionNotFound({ id });
          case "closed":
            return yield* new SessionClosed({ id });
          case "expired":
            return yield* new SessionExpired({ id, expiresAt: outcome.expiresAt });
        }
      });

    return {
      create: (session) =>
        Ref.modify(ref, (state): readonly [boolean, MemoryState] => {
          if (HashMap.has(state.sessions, session.id)) return [false, state];
          return [
            true,
            {
              ...state,
              sessions: HashMap.set(state.sessions, session.id, session),
              byMessage: reindex(state.byMessage, undefined, session),
            },
          ];
        }).pipe(
          Effect.flatMap((created) =>
            created ? Effect.void : Effect.fail(new SessionAlreadyExists({ id: session.id })),
          ),
        ),
      get: (id) =>
        Ref.get(ref).pipe(Effect.map((state) => Option.fromNullishOr(hget(state.sessions, id)))),
      update: (id, expectedVersion, update) =>
        write(id, expectedVersion, update, "interactionStored"),
      setState: (id, expectedVersion, state) =>
        write(id, expectedVersion, (current) => ({ ...current, state }), "stateStored"),
      attachMessage: (id, message) =>
        Effect.gen(function* () {
          const now = clock();
          const outcome = yield* Ref.modify(
            ref,
            (state): readonly [MutationOutcome, MemoryState] => {
              const current = hget(state.sessions, id);
              if (current === undefined) return [{ _tag: "missing" }, state];
              const advanced = advanceSession(current, { type: "attachMessage", now, message });
              if (advanced._tag === "closed") return [{ _tag: "closed" }, state];
              if (advanced._tag === "expired") {
                return [{ _tag: "expired", expiresAt: advanced.expiresAt }, state];
              }
              const next = advanced.session;
              return [
                { _tag: "ok", value: next },
                {
                  ...state,
                  sessions: HashMap.set(state.sessions, id, next),
                  byMessage: reindex(state.byMessage, current, next),
                },
              ];
            },
          );
          if (outcome._tag === "ok") return outcome.value;
          return yield* outcomeError(id, 0, outcome)!;
        }),
      findByMessage: (messageId) =>
        Ref.get(ref).pipe(
          Effect.map((state) => Option.fromNullishOr(hget(state.byMessage, messageId))),
        ),
      close: (id) =>
        Ref.modify(ref, (state): readonly [boolean, MemoryState] => {
          const current = hget(state.sessions, id);
          if (current === undefined) return [false, state];
          const advanced = advanceSession(current, { type: "close", now: clock() });
          // Keep the message index until sweep so late interactions can find
          // the record and observe a closed session.
          return [
            true,
            advanced._tag === "ok"
              ? { ...state, sessions: HashMap.set(state.sessions, id, advanced.session) }
              : state,
          ];
        }).pipe(
          Effect.flatMap((found) =>
            found ? Effect.void : Effect.fail(new SessionNotFound({ id })),
          ),
        ),
      sweep: (now) =>
        Ref.modify(ref, (state): readonly [number, MemoryState] => {
          let removed = 0;
          let sessions = HashMap.empty<string, MessageSession>();
          let byMessage = HashMap.empty<string, string>();
          for (const [id, session] of HashMap.entries(state.sessions)) {
            if (session.status === "closed" || isExpired(session, now)) {
              removed++;
              continue;
            }
            sessions = HashMap.set(sessions, id, session);
            byMessage = reindex(byMessage, undefined, session);
          }
          let leases = HashMap.empty<string, Lease>();
          for (const [id, held] of HashMap.entries(state.leases)) {
            if (HashMap.has(sessions, id)) leases = HashMap.set(leases, id, held);
          }
          return [removed, { sessions, byMessage, leases }];
        }),
      listActive: Ref.get(ref).pipe(
        Effect.map((state) => {
          const now = clock();
          return [...HashMap.values(state.sessions)].filter((session) => isActive(session, now));
        }),
      ),
      acquire: (id, owner, ttlMs) => lease(id, { _tag: "acquire", owner, ttlMs, now: clock() }),
      renew: (id, owner, ttlMs) => lease(id, { _tag: "renew", owner, ttlMs, now: clock() }),
      release: (id, owner) =>
        Ref.update(ref, (state) => {
          const current = leaseStateOf(hget(state.leases, id));
          const result = leaseTransition(current, { _tag: "release", owner });
          if (!result.changed) return state;
          return {
            ...state,
            leases:
              result.state._tag === "free"
                ? HashMap.remove(state.leases, id)
                : HashMap.set(state.leases, id, result.state),
          };
        }).pipe(Effect.asVoid),
    };
  });

/* -------------------------------------------------------------------------- */
/* File                                                                       */
/* -------------------------------------------------------------------------- */

const FORMAT = 1;

interface StoredSession {
  readonly format: number;
  readonly session: MessageSession;
}

const parseStored = (text: string): MessageSession => {
  const parsed = JSON.parse(text) as StoredSession;
  if (parsed.format !== FORMAT) {
    throw new Error(`Unsupported session store format ${String(parsed.format)}`);
  }
  return parsed.session;
};

/**
 * A JSON-file store for local development and single-instance deployments.
 *
 * Each session is one file, written to a temporary name and renamed. CAS is
 * checked before the write, but this is not a multi-writer transaction:
 * use a real database when several processes share a directory.
 */
const fileStore = (
  directory: string,
  clock: () => number = Date.now,
): Effect.Effect<MessageSessionStoreShape, SessionStoreError, FileSystemService | PathService> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(directory);

    yield* fs
      .makeDirectory(root, { recursive: true })
      .pipe(
        Effect.mapError((cause) => storeError(`Could not create session directory ${root}`, cause)),
      );

    const fileOf = (id: string): string => path.join(root, `${encodeURIComponent(id)}.json`);

    const parse = (
      text: string,
      message: string,
    ): Effect.Effect<MessageSession, SessionStoreError> =>
      Effect.try({
        try: () => parseStored(text),
        catch: (cause) => storeError(message, cause),
      });

    const read = (id: string): Effect.Effect<MessageSession | undefined, SessionStoreError> =>
      fs.readFileString(fileOf(id)).pipe(
        Effect.flatMap((text) => parse(text, `Could not read session ${id}`)),
        Effect.catchTag("PlatformError", (error) =>
          error.reason._tag === "NotFound"
            ? Effect.undefined
            : Effect.fail(storeError(`Could not read session ${id}`, error)),
        ),
      );

    const bodyOf = (session: MessageSession): string =>
      JSON.stringify({ format: FORMAT, session } satisfies StoredSession, null, 2);

    const write = (session: MessageSession): Effect.Effect<void, SessionStoreError> =>
      Effect.gen(function* () {
        const target = fileOf(session.id);
        const temporary = `${target}.${SecureRandom.uuidV4Unsafe()}.tmp`;
        yield* fs.writeFileString(temporary, bodyOf(session));
        yield* fs.rename(temporary, target);
      }).pipe(
        Effect.mapError((cause) => storeError(`Could not write session ${session.id}`, cause)),
      );

    const writeNew = (
      session: MessageSession,
    ): Effect.Effect<void, SessionStoreError | SessionAlreadyExists> =>
      fs
        .writeFileString(fileOf(session.id), bodyOf(session), { flag: "wx" })
        .pipe(
          Effect.mapError((cause) =>
            cause.reason._tag === "AlreadyExists"
              ? new SessionAlreadyExists({ id: session.id })
              : storeError(`Could not create session ${session.id}`, cause),
          ),
        );

    const readOrFail = (id: string, _message: string) =>
      Effect.filterOrFail(
        read(id),
        (session): session is MessageSession => session !== undefined,
        () => new SessionNotFound({ id }),
      );

    const mutate = (
      id: string,
      expectedVersion: number,
      mutation: SessionMutation,
    ): Effect.Effect<MessageSession, MutationError> =>
      Effect.gen(function* () {
        const current = yield* readOrFail(id, `Could not read session ${id}`);
        const advanced = advanceSession(current, mutation);
        if (advanced._tag !== "ok") return yield* advanceError(id, advanced);
        if (current.version !== expectedVersion) {
          return yield* new SessionConflict({
            id,
            expected: expectedVersion,
            actual: current.version,
          });
        }
        yield* write(advanced.session);
        return advanced.session;
      });

    const leaseOf = (id: string): string => `${fileOf(id)}.lock`;

    const readLease = (id: string): Effect.Effect<Lease | undefined, SessionStoreError> =>
      fs.readFileString(leaseOf(id)).pipe(
        Effect.flatMap((text) =>
          Effect.try({
            try: () => JSON.parse(text) as Lease,
            catch: (cause) => storeError(`Could not read lease ${id}`, cause),
          }),
        ),
        Effect.catchTag("PlatformError", (error) =>
          error.reason._tag === "NotFound"
            ? Effect.undefined
            : Effect.fail(storeError(`Could not read lease ${id}`, error)),
        ),
      );

    const writeLease = (id: string, lease: Lease): Effect.Effect<boolean, SessionStoreError> =>
      fs.writeFileString(leaseOf(id), JSON.stringify(lease), { flag: "wx" }).pipe(
        Effect.as(true),
        Effect.catchTag("PlatformError", (error) =>
          error.reason._tag === "AlreadyExists"
            ? Effect.succeed(false)
            : Effect.fail(storeError(`Could not write lease ${id}`, error)),
        ),
      );

    const removeLease = (id: string): Effect.Effect<void, SessionStoreError> =>
      fs
        .remove(leaseOf(id), { force: true })
        .pipe(Effect.mapError((cause) => storeError(`Could not remove lease ${id}`, cause)));

    const all = (): Effect.Effect<ReadonlyArray<MessageSession>, SessionStoreError> =>
      fs.readDirectory(root).pipe(
        Effect.mapError((cause) => storeError("Could not list session directory", cause)),
        Effect.flatMap((names) =>
          Effect.forEach(
            names.filter((name) => name.endsWith(".json")),
            (name) =>
              fs.readFileString(path.join(root, name)).pipe(
                Effect.mapError((cause) =>
                  storeError(`Could not read session file ${name}`, cause),
                ),
                Effect.flatMap((text) => parse(text, `Could not read session file ${name}`)),
              ),
            { concurrency: 8 },
          ),
        ),
      );

    return {
      create: (session) => writeNew(session),
      get: (id) => read(id).pipe(Effect.map(Option.fromNullishOr)),
      update: (id, expectedVersion, update) =>
        mutate(id, expectedVersion, { type: "update", now: clock(), update }),
      setState: (id, expectedVersion, state) =>
        mutate(id, expectedVersion, { type: "setState", now: clock(), state }),
      attachMessage: (id, message) =>
        Effect.gen(function* () {
          const current = yield* readOrFail(id, `Could not read session ${id}`);
          const advanced = advanceSession(current, {
            type: "attachMessage",
            now: clock(),
            message,
          });
          if (advanced._tag !== "ok") return yield* advanceError(id, advanced);
          yield* write(advanced.session);
          return advanced.session;
        }),
      findByMessage: (messageId) =>
        all().pipe(
          Effect.map((sessions) => {
            const found = sessions.find((session) => session.message?.id === messageId);
            return found === undefined ? Option.none() : Option.some(found.id);
          }),
        ),
      close: (id) =>
        Effect.gen(function* () {
          const current = yield* readOrFail(id, `Could not read session ${id}`);
          const advanced = advanceSession(current, { type: "close", now: clock() });
          if (advanced._tag !== "ok")
            return yield* Effect.die(new Error(`close(${id}) cannot fail`));
          if (advanced.session !== current) yield* write(advanced.session);
        }),
      sweep: (now) =>
        all().pipe(
          Effect.flatMap((sessions) =>
            Effect.reduce(
              sessions,
              () => 0,
              (removed, session) =>
                session.status === "closed" || isExpired(session, now)
                  ? removeLease(session.id).pipe(
                      Effect.andThen(
                        fs
                          .remove(fileOf(session.id), { force: true })
                          .pipe(
                            Effect.mapError((cause) =>
                              storeError(`Could not remove session ${session.id}`, cause),
                            ),
                          ),
                      ),
                      Effect.as(removed + 1),
                    )
                  : Effect.succeed(removed),
            ),
          ),
        ),
      listActive: all().pipe(
        Effect.map((sessions) => sessions.filter((session) => isActive(session, clock()))),
      ),
      acquire: (id, owner, ttlMs) =>
        Effect.gen(function* () {
          const now = clock();
          const found = yield* read(id);
          if (found === undefined) return yield* new SessionNotFound({ id });
          const blocked = checkSessionMutable(found, now);
          if (blocked !== undefined) return yield* blocked;
          const current = yield* readLease(id);
          const next = leaseTransition(leaseStateOf(current), {
            _tag: "acquire",
            owner,
            ttlMs,
            now,
          });
          if (!next.ok) return false;
          if (current !== undefined) yield* removeLease(id);
          let written = yield* writeLease(id, next.state as Lease);
          if (!written) {
            const raced = yield* readLease(id);
            if (raced !== undefined && raced.until <= now) {
              yield* removeLease(id);
              written = yield* writeLease(id, next.state as Lease);
            }
          }
          return written;
        }),
      renew: (id, owner, ttlMs) =>
        Effect.gen(function* () {
          const now = clock();
          const found = yield* read(id);
          if (found === undefined) return yield* new SessionNotFound({ id });
          const blocked = checkSessionMutable(found, now);
          if (blocked !== undefined) return yield* blocked;
          const current = yield* readLease(id);
          const next = leaseTransition(leaseStateOf(current), { _tag: "renew", owner, ttlMs, now });
          if (!next.ok) return false;
          yield* fs
            .writeFileString(leaseOf(id), JSON.stringify(next.state))
            .pipe(Effect.mapError((cause) => storeError(`Could not renew lease ${id}`, cause)));
          return true;
        }),
      release: (id, owner) =>
        Effect.gen(function* () {
          const current = yield* readLease(id);
          if (current === undefined) return;
          const next = leaseTransition(leaseStateOf(current), { _tag: "release", owner });
          if (next.ok) yield* removeLease(id);
        }),
    };
  });

/* -------------------------------------------------------------------------- */
/* Layers                                                                     */
/* -------------------------------------------------------------------------- */

/** A per-process store, useful for tests and a single gateway. */
export const layerMemory: Layer.Layer<MessageSessionStore> = Layer.effect(
  MessageSessionStore,
  memoryStore(),
);

/** A memory store with an injected clock, for deterministic tests. */
export const makeMemoryStore = (
  clock: () => number = Date.now,
): Effect.Effect<MessageSessionStoreShape> => memoryStore(clock);

/** A directory of JSON session files. */
export const layerFile = (
  directory: string,
): Layer.Layer<MessageSessionStore, SessionStoreError, FileSystemService | PathService> =>
  Layer.effect(MessageSessionStore, fileStore(directory));

/** A file store with an injected clock, for deterministic tests. */
export const makeFileStore = (
  directory: string,
  clock: () => number = Date.now,
): Effect.Effect<MessageSessionStoreShape, SessionStoreError, FileSystemService | PathService> =>
  fileStore(directory, clock);
