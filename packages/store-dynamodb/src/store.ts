import {
  advanceError,
  advanceSession,
  checkSessionMutable,
  isActive,
  MessageSessionSchema,
  MessageSessionStore,
  nowMillis,
  SessionAdvance,
  SessionMutation,
  sessionAlreadyExists,
  sessionConflict,
  sessionLeaseLost,
  sessionNotFound,
  sessionPageLimit,
  SessionStoreError,
  storeError,
  type MessageSession,
  type MessageSessionStoreShape,
  type SessionClosed,
  type SessionExpired,
  type SessionMessageRef,
  type SessionNotFound,
  type SessionSweepPage,
  type StrongMessageSessionStore,
} from "@arona/core";
import { Effect, Layer, Option, Schema } from "effect";
import {
  ACTIVE_VALUE,
  DEFAULT_ACTIVE_INDEX,
  DEFAULT_TABLE_NAME,
  type DynamoConditionalFailure,
  type DynamoFailure,
  type DynamoItem,
  type DynamoLike,
  type DynamoStoreOptions,
  type DynamoUpdateResult,
} from "./types";

const DEFAULT_TOMBSTONE_TTL_MS = 60 * 60 * 1_000;

const SESSION_PREFIX = "session#";
const MESSAGE_PREFIX = "message#";

const sessionKey = (id: string): DynamoItem => ({ pk: `${SESSION_PREFIX}${id}` });
const messageKey = (messageId: string): DynamoItem => ({ pk: `${MESSAGE_PREFIX}${messageId}` });

/** Attribute names are always escaped so reserved words never leak into an expression. */
const NAMES = {
  pk: "#pk",
  id: "#id",
  version: "#version",
  rev: "#rev",
  status: "#status",
  component: "#component",
  build: "#build",
  props: "#props",
  state: "#state",
  messageId: "#messageId",
  channelId: "#channelId",
  guildId: "#guildId",
  ephemeral: "#ephemeral",
  createdAt: "#createdAt",
  updatedAt: "#updatedAt",
  expiresAt: "#expiresAt",
  lastInteractionId: "#lastInteractionId",
  active: "#active",
  leaseOwner: "#leaseOwner",
  leaseUntil: "#leaseUntil",
  swept: "#swept",
  ttl: "#ttl",
  timers: "#timers",
  sessionId: "#sessionId",
} as const;

type NameKey = keyof typeof NAMES;

const expressionNames = (keys: ReadonlyArray<NameKey>): Record<string, string> =>
  Object.fromEntries(keys.map((key) => [NAMES[key], key]));

/** `attribute_not_exists(#expiresAt) OR #expiresAt > :now`. */
const notExpired = `(attribute_not_exists(${NAMES.expiresAt}) OR ${NAMES.expiresAt} > :now)`;

/** A record that a previous sweep has not tombstoned. */
const notSwept = `(attribute_not_exists(${NAMES.swept}) OR ${NAMES.swept} = :notSwept)`;

/** Existence, mutability and not-swept, in the order core's other stores check. */
const writable = `attribute_exists(${NAMES.pk}) AND ${NAMES.status} <> :closed AND ${notExpired} AND ${notSwept}`;

const StoredSession = Schema.Struct({
  pk: Schema.String,
  id: Schema.String,
  version: Schema.Int,
  rev: Schema.optional(Schema.Int),
  status: Schema.Literals(["pending", "active", "closed"]),
  component: Schema.String,
  build: Schema.String,
  props: Schema.String,
  state: Schema.optional(Schema.String),
  timers: Schema.optional(Schema.String),
  messageId: Schema.optional(Schema.String),
  channelId: Schema.optional(Schema.String),
  guildId: Schema.optional(Schema.String),
  ephemeral: Schema.Boolean,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  expiresAt: Schema.optional(Schema.Finite),
  lastInteractionId: Schema.optional(Schema.String),
  active: Schema.optional(Schema.String),
  leaseOwner: Schema.optional(Schema.String),
  leaseUntil: Schema.optional(Schema.Finite),
  ttl: Schema.optional(Schema.Finite),
  swept: Schema.optional(Schema.Boolean),
});

const MessagePointer = Schema.Struct({
  pk: Schema.String,
  sessionId: Schema.optional(Schema.String),
  ttl: Schema.optional(Schema.Finite),
  swept: Schema.optional(Schema.Boolean),
});

const SessionIdOnly = Schema.Struct({ id: Schema.String });

const CursorJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

interface StoredRow {
  readonly session: MessageSession;
  readonly rev: number;
  readonly swept: boolean;
  readonly leaseOwner?: string | undefined;
  readonly leaseUntil?: number | undefined;
}

const fail = (message: string, cause: unknown): SessionStoreError => storeError(message, cause);

const decodeJson = (text: string, label: string): Effect.Effect<unknown, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.mapError((cause) => fail(`DynamoDB ${label} failed to parse`, cause)),
  );

const decodeSession = (
  item: DynamoItem,
  operation: string,
): Effect.Effect<StoredRow, SessionStoreError> =>
  Effect.gen(function* () {
    const row = yield* Schema.decodeUnknownEffect(StoredSession)(item).pipe(
      Effect.mapError((cause) => fail(`DynamoDB session row is invalid (${operation})`, cause)),
    );
    const props = yield* decodeJson(row.props, `${operation} props`);
    const state = row.state === undefined ? undefined : yield* decodeJson(row.state, operation);
    const timers =
      row.timers === undefined || row.timers === ""
        ? undefined
        : yield* decodeJson(row.timers, `${operation} timers`);
    const message =
      row.messageId === undefined
        ? undefined
        : {
            id: row.messageId,
            ...(row.channelId === undefined ? {} : { channelId: row.channelId }),
            ...(row.guildId === undefined ? {} : { guildId: row.guildId }),
          };
    const session = yield* Schema.decodeUnknownEffect(MessageSessionSchema)({
      id: row.id,
      version: row.version,
      status: row.status,
      component: row.component,
      build: row.build,
      props,
      ...(state === undefined ? {} : { state }),
      ...(timers === undefined ? {} : { timers }),
      ...(message === undefined ? {} : { message }),
      ephemeral: row.ephemeral,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(row.expiresAt === undefined ? {} : { expiresAt: row.expiresAt }),
      ...(row.lastInteractionId === undefined ? {} : { lastInteractionId: row.lastInteractionId }),
    }).pipe(Effect.mapError((cause) => fail(`DynamoDB session is invalid (${operation})`, cause)));

    return {
      session,
      rev: row.rev ?? 0,
      swept: row.swept === true,
      ...(row.leaseOwner === undefined ? {} : { leaseOwner: row.leaseOwner }),
      ...(row.leaseUntil === undefined ? {} : { leaseUntil: row.leaseUntil }),
    };
  });

const holdsLease = (row: StoredRow, owner: string, now: number): boolean =>
  row.leaseOwner === owner && row.leaseUntil !== undefined && row.leaseUntil > now;

const encodeCursor = (key: DynamoItem): string => Schema.encodeSync(CursorJson)(key);

const decodeCursor = (cursor: string): Effect.Effect<DynamoItem, SessionStoreError> =>
  Schema.decodeEffect(CursorJson)(cursor).pipe(
    Effect.mapError((cause) => fail("DynamoDB session cursor is invalid", cause)),
  );

const ttlSeconds = (timestampMs: number): number => Math.ceil(timestampMs / 1_000);

const messageItem = (
  sessionId: string,
  messageId: string,
  expiresAt: number | undefined,
): DynamoItem => ({
  pk: `${MESSAGE_PREFIX}${messageId}`,
  sessionId,
  ...(expiresAt === undefined ? {} : { ttl: ttlSeconds(expiresAt) }),
});

const sessionItem = (session: MessageSession): DynamoItem => ({
  pk: `${SESSION_PREFIX}${session.id}`,
  id: session.id,
  version: session.version,
  status: session.status,
  component: session.component,
  build: session.build,
  props: JSON.stringify(session.props ?? null),
  ...(session.state === undefined ? {} : { state: JSON.stringify(session.state) }),
  ...(session.timers === undefined ? {} : { timers: JSON.stringify(session.timers) }),
  ...(session.message === undefined
    ? {}
    : {
        messageId: session.message.id,
        ...(session.message.channelId === undefined
          ? {}
          : { channelId: session.message.channelId }),
        ...(session.message.guildId === undefined ? {} : { guildId: session.message.guildId }),
      }),
  ephemeral: session.ephemeral,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  ...(session.expiresAt === undefined
    ? {}
    : { expiresAt: session.expiresAt, ttl: ttlSeconds(session.expiresAt) }),
  ...(session.lastInteractionId === undefined
    ? {}
    : { lastInteractionId: session.lastInteractionId }),
  ...(session.status === "closed" ? {} : { active: ACTIVE_VALUE }),
});

/**
 * A full session rewrite for a version-guarded `update`.
 *
 * Attributes that became undefined are removed explicitly, and the writer lease
 * is never touched, so a CAS that ran without a lease owner cannot clobber a
 * concurrent `acquire`.
 */
const sessionUpdate = (
  next: MessageSession,
  rev: number,
): {
  readonly update: string;
  readonly names: Record<string, string>;
  readonly values: DynamoItem;
} => {
  const sets: Array<string> = [];
  const removes: Array<string> = [];
  const values: Record<string, unknown> = {};
  const used = new Set<NameKey>();

  const set = (key: NameKey, placeholder: string, value: unknown): void => {
    sets.push(`${NAMES[key]} = ${placeholder}`);
    values[placeholder] = value;
    used.add(key);
  };

  const remove = (key: NameKey): void => {
    removes.push(NAMES[key]);
    used.add(key);
  };

  set("version", ":version", next.version);
  set("rev", ":nextRev", rev);
  set("status", ":status", next.status);
  set("component", ":component", next.component);
  set("build", ":build", next.build);
  set("props", ":props", JSON.stringify(next.props ?? null));
  set("ephemeral", ":ephemeral", next.ephemeral);
  set("updatedAt", ":updatedAt", next.updatedAt);
  if (next.status === "closed") remove("active");
  else set("active", ":active", ACTIVE_VALUE);

  if (next.state === undefined) remove("state");
  else set("state", ":state", JSON.stringify(next.state));

  if (next.timers === undefined) remove("timers");
  else set("timers", ":timers", JSON.stringify(next.timers));

  if (next.message === undefined) {
    remove("messageId");
    remove("channelId");
    remove("guildId");
  } else {
    set("messageId", ":messageId", next.message.id);
    if (next.message.channelId === undefined) remove("channelId");
    else set("channelId", ":channelId", next.message.channelId);
    if (next.message.guildId === undefined) remove("guildId");
    else set("guildId", ":guildId", next.message.guildId);
  }

  if (next.expiresAt === undefined) {
    remove("expiresAt");
    remove("ttl");
  } else {
    set("expiresAt", ":expiresAt", next.expiresAt);
    set("ttl", ":ttl", ttlSeconds(next.expiresAt));
  }

  if (next.lastInteractionId === undefined) remove("lastInteractionId");
  else set("lastInteractionId", ":lastInteractionId", next.lastInteractionId);

  return {
    update: `SET ${sets.join(", ")}${removes.length === 0 ? "" : ` REMOVE ${removes.join(", ")}`}`,
    names: expressionNames([...used]),
    values,
  };
};

const sessionFromResult = (
  result: DynamoUpdateResult,
  id: string,
  operation: string,
): Effect.Effect<MessageSession, SessionStoreError> =>
  result.Attributes === undefined
    ? Effect.fail(fail(`DynamoDB ${operation} returned no attributes for ${id}`, undefined))
    : decodeSession(result.Attributes, operation).pipe(Effect.map((row) => row.session));

/**
 * The DynamoDB session store.
 *
 * Every read that decides a write uses `ConsistentRead: true`, and every write
 * that depends on that read carries a condition, so a concurrent writer can only
 * lose with `SessionConflict` or `SessionLeaseLost`. `listActive` pages the
 * sparse active index, then re-reads each id strongly before returning it,
 * because a DynamoDB global secondary index cannot serve a consistent read.
 */
export const make = (
  dynamo: DynamoLike,
  options: DynamoStoreOptions = {},
): StrongMessageSessionStore => {
  const tableName = options.tableName ?? DEFAULT_TABLE_NAME;
  const activeIndexName = options.activeIndexName ?? DEFAULT_ACTIVE_INDEX;
  const clock = options.clock ?? nowMillis;
  const tombstoneTtlMs = options.tombstoneTtlMs ?? DEFAULT_TOMBSTONE_TTL_MS;

  /** Maps transport failures while leaving a conditional rejection for the caller. */
  const attempt = <A>(
    operation: string,
    effect: Effect.Effect<A, DynamoFailure>,
  ): Effect.Effect<A, SessionStoreError | DynamoConditionalFailure> =>
    effect.pipe(
      Effect.catchTag("DynamoRequestError", (cause) =>
        Effect.fail(fail(`DynamoDB session ${operation} failed`, cause)),
      ),
    );

  /** Maps every adapter failure; use when the request has no condition being interpreted. */
  const plain = <A>(
    operation: string,
    effect: Effect.Effect<A, DynamoFailure>,
  ): Effect.Effect<A, SessionStoreError> =>
    attempt(operation, effect).pipe(
      Effect.catchTag("DynamoConditionalFailure", () =>
        Effect.fail(fail(`DynamoDB session ${operation} was unexpectedly conditional`, undefined)),
      ),
    );

  const readRow = (id: string): Effect.Effect<Option.Option<StoredRow>, SessionStoreError> =>
    plain(
      "get",
      dynamo.getItem({ TableName: tableName, Key: sessionKey(id), ConsistentRead: true }),
    ).pipe(
      Effect.flatMap((result) =>
        result.Item === undefined
          ? Effect.succeedNone
          : decodeSession(result.Item, "get").pipe(
              Effect.map((row) =>
                row.swept || row.session.id !== id ? Option.none<StoredRow>() : Option.some(row),
              ),
            ),
      ),
    );

  const writeMessagePointer = (
    id: string,
    message: SessionMessageRef | undefined,
    expiresAt: number | undefined,
  ): Effect.Effect<void, SessionStoreError> =>
    message === undefined
      ? Effect.void
      : plain(
          "message index",
          dynamo.putItem({
            TableName: tableName,
            Item: messageItem(id, message.id, expiresAt),
          }),
        ).pipe(Effect.asVoid);

  const dropMessagePointer = (
    messageId: string,
    now: number,
  ): Effect.Effect<void, SessionStoreError> =>
    attempt(
      "message index tombstone",
      dynamo.updateItem({
        TableName: tableName,
        Key: messageKey(messageId),
        UpdateExpression: `SET ${NAMES.swept} = :swept, ${NAMES.ttl} = :ttl REMOVE ${NAMES.sessionId}`,
        ConditionExpression: `attribute_exists(${NAMES.pk})`,
        ExpressionAttributeNames: expressionNames(["pk", "swept", "ttl", "sessionId"]),
        ExpressionAttributeValues: {
          ":swept": true,
          ":ttl": ttlSeconds(now + tombstoneTtlMs),
        },
      }),
    ).pipe(
      Effect.catchTag("DynamoConditionalFailure", () => Effect.void),
      Effect.asVoid,
    );

  /** Moves the message index when a write changed the session's platform message. */
  const syncMessagePointer = (
    previous: MessageSession,
    next: MessageSession,
    now: number,
  ): Effect.Effect<void, SessionStoreError> =>
    Effect.gen(function* () {
      const before = previous.message?.id;
      const after = next.message?.id;
      if (before === after) return;
      if (before !== undefined) yield* dropMessagePointer(before, now);
      yield* writeMessagePointer(next.id, next.message, next.expiresAt);
    });

  const mutationFailure = (
    id: string,
    expectedVersion: number,
    now: number,
    leaseOwner: string | undefined,
  ) =>
    Effect.gen(function* () {
      const after = yield* readRow(id);
      if (Option.isNone(after)) return yield* sessionNotFound(id);
      const blocked = checkSessionMutable(after.value.session, now);
      if (blocked !== undefined) return yield* blocked;
      if (leaseOwner !== undefined && !holdsLease(after.value, leaseOwner, now)) {
        return yield* sessionLeaseLost(id, leaseOwner);
      }
      return yield* sessionConflict(id, expectedVersion, after.value.session.version);
    });

  const leaseDenied = (
    id: string,
    now: number,
  ): Effect.Effect<boolean, SessionStoreError | SessionNotFound | SessionClosed | SessionExpired> =>
    Effect.gen(function* () {
      const found = yield* readRow(id);
      if (Option.isNone(found)) return yield* sessionNotFound(id);
      const blocked = checkSessionMutable(found.value.session, now);
      return blocked === undefined ? false : yield* blocked;
    });

  const tombstone = (
    id: string,
    messageId: string | undefined,
    now: number,
  ): Effect.Effect<boolean, SessionStoreError> =>
    Effect.gen(function* () {
      const applied = yield* attempt(
        "sweep",
        dynamo.updateItem({
          TableName: tableName,
          Key: sessionKey(id),
          UpdateExpression: `SET ${NAMES.swept} = :swept, ${NAMES.ttl} = :ttl REMOVE ${NAMES.active}, ${NAMES.leaseOwner}, ${NAMES.leaseUntil}`,
          ConditionExpression: `attribute_exists(${NAMES.pk}) AND ${notSwept}`,
          ExpressionAttributeNames: expressionNames([
            "pk",
            "swept",
            "ttl",
            "active",
            "leaseOwner",
            "leaseUntil",
          ]),
          ExpressionAttributeValues: {
            ":swept": true,
            ":notSwept": false,
            ":ttl": ttlSeconds(now + tombstoneTtlMs),
          },
        }),
      ).pipe(
        Effect.as(true),
        Effect.catchTag("DynamoConditionalFailure", () => Effect.succeed(false)),
      );
      if (!applied) return false;
      if (messageId !== undefined) yield* dropMessagePointer(messageId, now);
      return true;
    });

  return {
    consistency: "strong",

    create: (session) =>
      Effect.gen(function* () {
        yield* attempt(
          "create",
          dynamo.putItem({
            TableName: tableName,
            Item: sessionItem(session),
            ConditionExpression: `attribute_not_exists(${NAMES.pk}) OR (attribute_exists(${NAMES.swept}) AND ${NAMES.swept} = :swept)`,
            ExpressionAttributeNames: expressionNames(["pk", "swept"]),
            ExpressionAttributeValues: { ":swept": true },
          }),
        ).pipe(Effect.catchTag("DynamoConditionalFailure", () => sessionAlreadyExists(session.id)));
        yield* writeMessagePointer(session.id, session.message, session.expiresAt);
      }),

    get: (id) => readRow(id).pipe(Effect.map(Option.map((row) => row.session))),

    update: (id, expectedVersion, update, leaseOwner) =>
      Effect.gen(function* () {
        const now = clock();
        const found = yield* readRow(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
        const current = found.value.session;
        const blocked = checkSessionMutable(current, now);
        if (blocked !== undefined) return yield* blocked;
        if (leaseOwner !== undefined && !holdsLease(found.value, leaseOwner, now)) {
          return yield* sessionLeaseLost(id, leaseOwner);
        }
        if (current.version !== expectedVersion) {
          return yield* sessionConflict(id, expectedVersion, current.version);
        }
        const advanced = advanceSession(current, SessionMutation.update({ now, update }));
        if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
        const next = advanced.session;
        const expression = sessionUpdate(next, found.value.rev + 1);
        const conditionNames: Array<NameKey> = [
          "version",
          "rev",
          "pk",
          "status",
          "expiresAt",
          "swept",
        ];
        if (leaseOwner !== undefined) conditionNames.push("leaseOwner", "leaseUntil");
        const result = yield* attempt(
          "update",
          dynamo.updateItem({
            TableName: tableName,
            Key: sessionKey(id),
            UpdateExpression: expression.update,
            ConditionExpression:
              `${NAMES.version} = :expected AND (attribute_not_exists(${NAMES.rev}) OR ${NAMES.rev} = :expectedRev) AND ${writable}` +
              (leaseOwner === undefined
                ? ""
                : ` AND ${NAMES.leaseOwner} = :leaseOwner AND ${NAMES.leaseUntil} > :now`),
            ExpressionAttributeNames: {
              ...expression.names,
              ...expressionNames(conditionNames),
            },
            ExpressionAttributeValues: {
              ...expression.values,
              ":expected": expectedVersion,
              ":expectedRev": found.value.rev,
              ":closed": "closed",
              ":notSwept": false,
              ":now": now,
              ...(leaseOwner === undefined ? {} : { ":leaseOwner": leaseOwner }),
            },
            ReturnValues: "ALL_NEW",
          }),
        ).pipe(
          Effect.catchTag("DynamoConditionalFailure", () =>
            mutationFailure(id, expectedVersion, now, leaseOwner),
          ),
        );
        yield* syncMessagePointer(current, next, now);
        return yield* sessionFromResult(result, id, "update");
      }),

    setState: (id, expectedVersion, state) =>
      Effect.gen(function* () {
        const now = clock();
        const found = yield* readRow(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
        const current = found.value.session;
        const blocked = checkSessionMutable(current, now);
        if (blocked !== undefined) return yield* blocked;
        if (current.version !== expectedVersion) {
          return yield* sessionConflict(id, expectedVersion, current.version);
        }
        const advanced = advanceSession(current, SessionMutation.setState({ now, state }));
        if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
        const next = advanced.session;
        const expression = sessionUpdate(next, found.value.rev + 1);
        const result = yield* attempt(
          "setState",
          dynamo.updateItem({
            TableName: tableName,
            Key: sessionKey(id),
            UpdateExpression: expression.update,
            ConditionExpression: `${NAMES.version} = :expected AND (attribute_not_exists(${NAMES.rev}) OR ${NAMES.rev} = :expectedRev) AND ${writable}`,
            ExpressionAttributeNames: {
              ...expression.names,
              ...expressionNames(["version", "rev", "pk", "status", "expiresAt", "swept"]),
            },
            ExpressionAttributeValues: {
              ...expression.values,
              ":expected": expectedVersion,
              ":expectedRev": found.value.rev,
              ":closed": "closed",
              ":notSwept": false,
              ":now": now,
            },
            ReturnValues: "ALL_NEW",
          }),
        ).pipe(
          Effect.catchTag("DynamoConditionalFailure", () =>
            mutationFailure(id, expectedVersion, now, undefined),
          ),
        );
        return yield* sessionFromResult(result, id, "setState");
      }),

    attachMessage: (id, message) =>
      Effect.gen(function* () {
        const now = clock();
        const found = yield* readRow(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
        const current = found.value.session;
        const advanced = advanceSession(current, SessionMutation.attachMessage({ now, message }));
        if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
        const next = advanced.session;

        const sets = [
          `${NAMES.status} = :status`,
          `${NAMES.rev} = :nextRev`,
          `${NAMES.messageId} = :messageId`,
          `${NAMES.updatedAt} = :updatedAt`,
        ];
        const removes: Array<string> = [];
        const values: Record<string, unknown> = {
          ":status": next.status,
          ":nextRev": found.value.rev + 1,
          ":expectedRev": found.value.rev,
          ":messageId": message.id,
          ":updatedAt": next.updatedAt,
        };
        const used = new Set<NameKey>([
          "pk",
          "rev",
          "status",
          "messageId",
          "updatedAt",
          "expiresAt",
          "swept",
          "channelId",
          "guildId",
        ]);

        if (message.channelId === undefined) removes.push(NAMES.channelId);
        else {
          sets.push(`${NAMES.channelId} = :channelId`);
          values[":channelId"] = message.channelId;
        }

        if (message.guildId === undefined) removes.push(NAMES.guildId);
        else {
          sets.push(`${NAMES.guildId} = :guildId`);
          values[":guildId"] = message.guildId;
        }

        const result = yield* attempt(
          "attachMessage",
          dynamo.updateItem({
            TableName: tableName,
            Key: sessionKey(id),
            UpdateExpression: `SET ${sets.join(", ")}${removes.length === 0 ? "" : ` REMOVE ${removes.join(", ")}`}`,
            ConditionExpression: `${writable} AND (attribute_not_exists(${NAMES.rev}) OR ${NAMES.rev} = :expectedRev)`,
            ExpressionAttributeNames: expressionNames([...used]),
            ExpressionAttributeValues: {
              ...values,
              ":closed": "closed",
              ":notSwept": false,
              ":now": now,
            },
            ReturnValues: "ALL_NEW",
          }),
        ).pipe(
          Effect.catchTag("DynamoConditionalFailure", () =>
            mutationFailure(id, current.version, now, undefined),
          ),
        );
        yield* syncMessagePointer(current, next, now);
        return yield* sessionFromResult(result, id, "attachMessage");
      }),

    findByMessage: (messageId) =>
      plain(
        "findByMessage",
        dynamo.getItem({ TableName: tableName, Key: messageKey(messageId), ConsistentRead: true }),
      ).pipe(
        Effect.flatMap((result) => {
          if (result.Item === undefined) return Effect.succeedNone;
          return Schema.decodeUnknownEffect(MessagePointer)(result.Item).pipe(
            Effect.map((pointer) =>
              pointer.swept === true || pointer.sessionId === undefined
                ? Option.none<string>()
                : Option.some(pointer.sessionId),
            ),
            Effect.mapError((cause) =>
              fail(`DynamoDB message index is invalid: ${messageId}`, cause),
            ),
          );
        }),
      ),

    close: (id) =>
      Effect.gen(function* () {
        const now = clock();
        yield* attempt(
          "close",
          dynamo.updateItem({
            TableName: tableName,
            Key: sessionKey(id),
            UpdateExpression: `SET ${NAMES.status} = :closed, ${NAMES.updatedAt} = :now ADD ${NAMES.version} :one, ${NAMES.rev} :one REMOVE ${NAMES.active}`,
            ConditionExpression: `attribute_exists(${NAMES.pk}) AND ${NAMES.status} <> :closed AND ${notSwept}`,
            ExpressionAttributeNames: expressionNames([
              "pk",
              "status",
              "updatedAt",
              "version",
              "rev",
              "active",
              "swept",
            ]),
            ExpressionAttributeValues: {
              ":closed": "closed",
              ":now": now,
              ":one": 1,
              ":notSwept": false,
            },
          }),
        ).pipe(
          Effect.catchTag("DynamoConditionalFailure", () =>
            Effect.gen(function* () {
              const found = yield* readRow(id);
              if (Option.isNone(found)) return yield* sessionNotFound(id);
            }),
          ),
        );
      }),

    sweep: (now, options) =>
      Effect.gen(function* () {
        const limit = sessionPageLimit(options?.limit);
        const start =
          options?.cursor === undefined ? undefined : yield* decodeCursor(options.cursor);
        const page = yield* plain(
          "sweep",
          dynamo.scan({
            TableName: tableName,
            FilterExpression: `(${NAMES.status} = :closed OR (attribute_exists(${NAMES.expiresAt}) AND ${NAMES.expiresAt} <= :now)) AND ${notSwept}`,
            ExpressionAttributeNames: expressionNames(["status", "expiresAt", "swept"]),
            ExpressionAttributeValues: { ":closed": "closed", ":now": now, ":notSwept": false },
            Limit: limit,
            ConsistentRead: true,
            ...(start === undefined ? {} : { ExclusiveStartKey: start }),
          }),
        );
        const items = page.Items ?? [];
        let removed = 0;
        for (const item of items) {
          const decoded = yield* Effect.option(decodeSession(item, "sweep"));
          if (Option.isNone(decoded)) continue;
          const applied = yield* tombstone(
            decoded.value.session.id,
            decoded.value.session.message?.id,
            now,
          );
          if (applied) removed += 1;
        }
        const next = page.LastEvaluatedKey;
        const result: SessionSweepPage = {
          removed,
          ...(next === undefined ? {} : { cursor: encodeCursor(next) }),
        };
        return result;
      }),

    listActive: (options) =>
      Effect.gen(function* () {
        const limit = sessionPageLimit(options?.limit);
        const now = clock();
        const sessions: Array<MessageSession> = [];
        let start = options?.cursor === undefined ? undefined : yield* decodeCursor(options.cursor);
        let last: DynamoItem | undefined;

        while (sessions.length < limit) {
          const remaining = limit - sessions.length;
          const page = yield* plain(
            "listActive",
            dynamo.query({
              TableName: tableName,
              IndexName: activeIndexName,
              KeyConditionExpression: `${NAMES.active} = :active`,
              ProjectionExpression: NAMES.id,
              ExpressionAttributeNames: expressionNames(["active", "id"]),
              ExpressionAttributeValues: { ":active": ACTIVE_VALUE },
              Limit: remaining,
              ...(start === undefined ? {} : { ExclusiveStartKey: start }),
            }),
          );
          const items = page.Items ?? [];
          last = page.LastEvaluatedKey;
          for (const item of items) {
            const decoded = yield* Schema.decodeUnknownEffect(SessionIdOnly)(item).pipe(
              Effect.mapError((cause) => fail("DynamoDB active index row is invalid", cause)),
            );
            const found = yield* readRow(decoded.id);
            if (Option.isSome(found) && isActive(found.value.session, now)) {
              sessions.push(found.value.session);
            }
          }
          if (last === undefined || items.length === 0) break;
          start = last;
        }

        return {
          sessions,
          ...(last === undefined ? {} : { cursor: encodeCursor(last) }),
        };
      }),

    acquire: (id, owner, ttlMs) =>
      Effect.gen(function* () {
        const now = clock();
        return yield* attempt(
          "acquire",
          dynamo.updateItem({
            TableName: tableName,
            Key: sessionKey(id),
            UpdateExpression: `SET ${NAMES.leaseOwner} = :owner, ${NAMES.leaseUntil} = :until`,
            ConditionExpression: `${writable} AND (attribute_not_exists(${NAMES.leaseOwner}) OR attribute_not_exists(${NAMES.leaseUntil}) OR ${NAMES.leaseUntil} <= :now OR ${NAMES.leaseOwner} = :owner)`,
            ExpressionAttributeNames: expressionNames([
              "pk",
              "status",
              "expiresAt",
              "swept",
              "leaseOwner",
              "leaseUntil",
            ]),
            ExpressionAttributeValues: {
              ":closed": "closed",
              ":notSwept": false,
              ":now": now,
              ":owner": owner,
              ":until": now + ttlMs,
            },
          }),
        ).pipe(
          Effect.as(true),
          Effect.catchTag("DynamoConditionalFailure", () => leaseDenied(id, now)),
        );
      }),

    renew: (id, owner, ttlMs) =>
      Effect.gen(function* () {
        const now = clock();
        return yield* attempt(
          "renew",
          dynamo.updateItem({
            TableName: tableName,
            Key: sessionKey(id),
            UpdateExpression: `SET ${NAMES.leaseUntil} = :until`,
            ConditionExpression: `${writable} AND ${NAMES.leaseOwner} = :owner AND ${NAMES.leaseUntil} > :now`,
            ExpressionAttributeNames: expressionNames([
              "pk",
              "status",
              "expiresAt",
              "swept",
              "leaseOwner",
              "leaseUntil",
            ]),
            ExpressionAttributeValues: {
              ":closed": "closed",
              ":notSwept": false,
              ":now": now,
              ":owner": owner,
              ":until": now + ttlMs,
            },
          }),
        ).pipe(
          Effect.as(true),
          Effect.catchTag("DynamoConditionalFailure", () => leaseDenied(id, now)),
        );
      }),

    release: (id, owner) =>
      attempt(
        "release",
        dynamo.updateItem({
          TableName: tableName,
          Key: sessionKey(id),
          UpdateExpression: `REMOVE ${NAMES.leaseOwner}, ${NAMES.leaseUntil}`,
          ConditionExpression: `attribute_exists(${NAMES.pk}) AND ${NAMES.leaseOwner} = :owner`,
          ExpressionAttributeNames: expressionNames(["pk", "leaseOwner", "leaseUntil"]),
          ExpressionAttributeValues: { ":owner": owner },
        }),
      ).pipe(
        Effect.catchTag("DynamoConditionalFailure", () => Effect.void),
        Effect.asVoid,
      ),
  };
};

/**
 * A DynamoDB-backed `MessageSessionStore` for a {@link DynamoLike} adapter.
 *
 * The layer owns no resources: the AWS client's lifetime belongs to the
 * application, so closing it stays outside this layer.
 */
export const layer = (
  dynamo: DynamoLike,
  options: DynamoStoreOptions = {},
): Layer.Layer<MessageSessionStore> =>
  Layer.effect(
    MessageSessionStore,
    Effect.succeed<MessageSessionStoreShape>(make(dynamo, options)),
  );
