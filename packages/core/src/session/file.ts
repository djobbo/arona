import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import type { FileSystem as FileSystemService } from "effect/FileSystem";
import type { Path as PathService } from "effect/Path";
import { LeaseEvent, LeaseState, leaseTransition, type Lease } from "../state-machine";
import {
  SessionAdvance,
  SessionMutation,
  advanceError,
  advanceSession,
  checkSessionMutable,
  isActive,
} from "./advance";
import { decideMutation } from "./mutation";
import {
  MessageSessionSchema,
  SessionAlreadyExists,
  SessionStoreError,
  hasPlatformReason,
  leaseStateOf,
  nowMillis,
  sessionAlreadyExists,
  sessionConflict,
  sessionLeaseLost,
  sessionNotFound,
  sessionPageLimit,
  storeError,
  type MessageSession,
  type StrongMessageSessionStore,
  type MutationError,
} from "./schema";

const FORMAT = 1;

const StoredSessionSchema = Schema.Struct({
  format: Schema.Int,
  session: MessageSessionSchema,
});

const parseStored = (text: string): MessageSession => {
  const parsed = Schema.decodeSync(Schema.fromJsonString(StoredSessionSchema))(text);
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
export const fileStore = (
  directory: string,
  clock: () => number = nowMillis,
): Effect.Effect<StrongMessageSessionStore, SessionStoreError, FileSystemService | PathService> =>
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
          hasPlatformReason(error, "NotFound")
            ? Effect.undefined
            : Effect.fail(storeError(`Could not read session ${id}`, error)),
        ),
      );

    const bodyOf = (session: MessageSession): string =>
      JSON.stringify({ format: FORMAT, session }, null, 2);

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
            hasPlatformReason(cause, "AlreadyExists")
              ? sessionAlreadyExists(session.id)
              : storeError(`Could not create session ${session.id}`, cause),
          ),
        );

    const readOrFail = (id: string, _message: string) =>
      Effect.filterOrFail(
        read(id),
        (session): session is MessageSession => session !== undefined,
        () => sessionNotFound(id),
      );

    const mutate = (
      id: string,
      expectedVersion: number,
      mutation: SessionMutation,
      leaseOwner?: string,
    ): Effect.Effect<MessageSession, MutationError> =>
      Effect.gen(function* () {
        const current = yield* readOrFail(id, `Could not read session ${id}`);
        const now = clock();
        const held = yield* readLease(id);
        const leaseState = leaseStateOf(held);
        const decision = decideMutation({
          current,
          now,
          mutation,
          expectedVersion,
          leaseOwner,
          lease: LeaseState.$is("held")(leaseState)
            ? { owner: leaseState.owner, until: leaseState.until }
            : undefined,
        });
        if (decision.kind === "closed" || decision.kind === "expired") {
          return yield* decision.error;
        }
        if (decision.kind === "leaseLost") {
          return yield* sessionLeaseLost(id, leaseOwner ?? "");
        }
        if (decision.kind === "conflict") {
          return yield* sessionConflict(id, expectedVersion, decision.actual);
        }
        yield* write(decision.session);
        return decision.session;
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
          hasPlatformReason(error, "NotFound")
            ? Effect.undefined
            : Effect.fail(storeError(`Could not read lease ${id}`, error)),
        ),
      );

    const writeLease = (id: string, lease: Lease): Effect.Effect<boolean, SessionStoreError> =>
      fs.writeFileString(leaseOf(id), JSON.stringify(lease), { flag: "wx" }).pipe(
        Effect.as(true),
        Effect.catchTag("PlatformError", (error) =>
          hasPlatformReason(error, "AlreadyExists")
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

    const idOfFile = (name: string): string => decodeURIComponent(name.slice(0, -".json".length));

    // Ids are opaque keys, so paging must use the same code-unit order the
    // cursor comparison uses. `localeCompare` disagrees with `>` for mixed case
    // and skipped ids in later pages.
    const compareIds = (left: string, right: string): number => {
      if (left === right) return 0;
      return left < right ? -1 : 1;
    };

    const sessionPage = (
      after: string | undefined,
      limit: number,
    ): Effect.Effect<
      ReadonlyArray<{ readonly name: string; readonly id: string }>,
      SessionStoreError
    > =>
      fs.readDirectory(root).pipe(
        Effect.mapError((cause) => storeError("Could not list session directory", cause)),
        Effect.map((names) =>
          names
            .filter((name) => name.endsWith(".json"))
            .map((name) => ({ name, id: idOfFile(name) }))
            .filter((entry) => after === undefined || entry.id > after)
            .sort((left, right) => compareIds(left.id, right.id))
            .slice(0, limit),
        ),
      );

    const readNamed = (
      name: string,
      id: string,
    ): Effect.Effect<MessageSession, SessionStoreError> =>
      fs.readFileString(path.join(root, name)).pipe(
        Effect.mapError((cause) => storeError(`Could not read session ${id}`, cause)),
        Effect.flatMap((text) => parse(text, `Could not read session ${id}`)),
      );

    return {
      consistency: "strong",
      create: (session) => writeNew(session),
      get: (id) => read(id).pipe(Effect.map(Option.fromNullishOr)),
      update: (id, expectedVersion, update, leaseOwner) =>
        mutate(id, expectedVersion, SessionMutation.update({ now: clock(), update }), leaseOwner),
      setState: (id, expectedVersion, state) =>
        mutate(id, expectedVersion, SessionMutation.setState({ now: clock(), state })),
      attachMessage: (id, message) =>
        Effect.gen(function* () {
          const current = yield* readOrFail(id, `Could not read session ${id}`);
          const advanced = advanceSession(
            current,
            SessionMutation.attachMessage({ now: clock(), message }),
          );
          if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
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
          const advanced = advanceSession(current, SessionMutation.close({ now: clock() }));
          if (!SessionAdvance.$is("ok")(advanced))
            return yield* Effect.die(new Error(`close(${id}) cannot fail`));
          if (advanced.session !== current) yield* write(advanced.session);
        }),
      sweep: (now, options = {}) =>
        Effect.gen(function* () {
          const limit = sessionPageLimit(options.limit);
          const page = yield* sessionPage(options.cursor, limit);
          let removed = 0;

          for (const entry of page) {
            const session = yield* readNamed(entry.name, entry.id);
            if (isActive(session, now)) continue;
            yield* removeLease(session.id);
            yield* fs
              .remove(fileOf(session.id), { force: true })
              .pipe(
                Effect.mapError((cause) =>
                  storeError(`Could not remove session ${session.id}`, cause),
                ),
              );
            removed += 1;
          }

          const last = page[page.length - 1];
          return {
            removed,
            ...(page.length === limit && last !== undefined ? { cursor: last.id } : {}),
          };
        }),
      listActive: (options = {}) =>
        Effect.gen(function* () {
          const limit = sessionPageLimit(options.limit);
          const page = yield* sessionPage(options.cursor, limit);
          const sessions: Array<MessageSession> = [];

          for (const entry of page) {
            const session = yield* readNamed(entry.name, entry.id);
            if (isActive(session, clock())) sessions.push(session);
          }

          const last = page[page.length - 1];
          return {
            sessions,
            ...(page.length === limit && last !== undefined ? { cursor: last.id } : {}),
          };
        }),
      acquire: (id, owner, ttlMs) =>
        Effect.gen(function* () {
          const now = clock();
          const found = yield* read(id);
          if (found === undefined) return yield* sessionNotFound(id);
          const blocked = checkSessionMutable(found, now);
          if (blocked !== undefined) return yield* blocked;
          const current = yield* readLease(id);
          const next = leaseTransition(
            leaseStateOf(current),
            LeaseEvent.acquire({ owner, ttlMs, now }),
          );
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
          if (found === undefined) return yield* sessionNotFound(id);
          const blocked = checkSessionMutable(found, now);
          if (blocked !== undefined) return yield* blocked;
          const current = yield* readLease(id);
          const next = leaseTransition(
            leaseStateOf(current),
            LeaseEvent.renew({ owner, ttlMs, now }),
          );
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
          const next = leaseTransition(leaseStateOf(current), LeaseEvent.release({ owner }));
          if (next.ok) yield* removeLease(id);
        }),
    };
  });
