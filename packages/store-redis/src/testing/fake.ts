import type { RedisCommandError, RedisLike, RedisScanPage } from "../index";
import { RedisCommandError as RedisCommandErrorClass } from "../index";
import { SessionRecordSchema, type SessionRecord } from "../record";
import {
  acquireScript,
  casScript,
  createScript,
  listActiveScript,
  releaseScript,
  renewScript,
  sweepScript,
} from "../scripts";
import { Effect, HashMap, Option, Ref, Schema } from "effect";

interface FakeState {
  readonly strings: HashMap.HashMap<string, string>;
  readonly expiries: HashMap.HashMap<string, number>;
  readonly zsets: HashMap.HashMap<string, ReadonlyArray<string>>;
}

const emptyState = (): FakeState => ({
  strings: HashMap.empty(),
  expiries: HashMap.empty(),
  zsets: HashMap.empty(),
});

const LeaseSchema = Schema.Struct({
  owner: Schema.String,
  until: Schema.Finite,
});
type Lease = typeof LeaseSchema.Type;

const leaseFromJson = Schema.fromJsonString(LeaseSchema);

const decodeRecord = (raw: string): SessionRecord =>
  Schema.decodeSync(Schema.fromJsonString(SessionRecordSchema))(raw);

const decodeLease = (raw: string): Lease => Schema.decodeSync(leaseFromJson)(raw);

const encodeLease = (lease: Lease): string => Schema.encodeSync(leaseFromJson)(lease);

const commandError = (operation: string, message: string): RedisCommandError =>
  new RedisCommandErrorClass({ operation, message });

const required = (values: ReadonlyArray<string>, index: number): string => {
  const value = values[index];
  if (value === undefined) throw new Error(`Fake Redis missing value at ${index}`);
  return value;
};

const prune = (state: FakeState, now: number): FakeState => {
  const expiries = HashMap.filter(state.expiries, (at) => at > now);
  const strings = HashMap.filter(
    state.strings,
    (_value, key) => !HashMap.has(state.expiries, key) || HashMap.has(expiries, key),
  );
  return { ...state, strings, expiries };
};

const readString = (state: FakeState, key: string): string | undefined =>
  Option.getOrUndefined(HashMap.get(state.strings, key));

const setString = (
  state: FakeState,
  key: string,
  value: string,
  ttlMs: number,
  now: number,
): FakeState => ({
  ...state,
  strings: HashMap.set(state.strings, key, value),
  expiries:
    ttlMs > 0 ? HashMap.set(state.expiries, key, now + ttlMs) : HashMap.remove(state.expiries, key),
});

const deleteString = (state: FakeState, key: string): FakeState => ({
  ...state,
  strings: HashMap.remove(state.strings, key),
  expiries: HashMap.remove(state.expiries, key),
});

const membersOf = (state: FakeState, key: string): ReadonlyArray<string> =>
  Option.getOrElse(HashMap.get(state.zsets, key), (): ReadonlyArray<string> => []);

const zadd = (state: FakeState, key: string, member: string): FakeState => {
  const current = membersOf(state, key);
  if (current.includes(member)) return state;
  return {
    ...state,
    zsets: HashMap.set(state.zsets, key, [...current, member].sort()),
  };
};

const zrem = (state: FakeState, key: string, member: string): FakeState => ({
  ...state,
  zsets: HashMap.set(
    state.zsets,
    key,
    membersOf(state, key).filter((entry) => entry !== member),
  ),
});

const zrangeByLex = (
  state: FakeState,
  key: string,
  after: string,
  limit: number,
): ReadonlyArray<string> =>
  membersOf(state, key)
    .filter((member) => after === "" || member > after)
    .slice(0, limit);

const isActive = (record: SessionRecord, now: number): boolean =>
  record.session.status !== "closed" &&
  (record.session.expiresAt === undefined || record.session.expiresAt > now);

const isExpired = (record: SessionRecord, now: number): boolean =>
  record.session.expiresAt !== undefined && record.session.expiresAt <= now;

interface Applied {
  readonly state: FakeState;
  readonly reply: string;
}

const applyCreate = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  const sessionKey = required(keys, 0);
  const indexKey = required(keys, 1);
  const id = required(args, 0);
  const raw = required(args, 1);
  const ttl = Number(required(args, 2));
  const messagePrefix = required(args, 3);
  const messageId = required(args, 4);

  if (HashMap.has(state.strings, sessionKey)) {
    return { state, reply: JSON.stringify({ status: "exists" }) };
  }

  let next = setString(state, sessionKey, raw, ttl, now);
  next = zadd(next, indexKey, id);
  if (messageId !== "") {
    next = setString(next, `${messagePrefix}${messageId}`, id, ttl, now);
  }
  return { state: next, reply: JSON.stringify({ status: "ok" }) };
};

const applyCas = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  const sessionKey = required(keys, 0);
  const leaseKey = required(keys, 1);
  const expectedRev = Number(required(args, 0));
  const expectedVersion = required(args, 1);
  const nextRaw = required(args, 2);
  const ttl = Number(required(args, 5));
  const messagePrefix = required(args, 6);
  const oldMessage = required(args, 7);
  const newMessage = required(args, 8);
  const leaseOwner = required(args, 4);
  const guarded = required(args, 9) !== "0";

  const raw = readString(state, sessionKey);
  if (raw === undefined) {
    return { state, reply: JSON.stringify({ status: "missing" }) };
  }
  const record = decodeRecord(raw);
  if (record.rev !== expectedRev) {
    return { state, reply: JSON.stringify({ status: "retry" }) };
  }
  if (guarded && record.session.status === "closed") {
    return { state, reply: JSON.stringify({ status: "closed" }) };
  }
  if (guarded && isExpired(record, now)) {
    return {
      state,
      reply: JSON.stringify({ status: "expired", expiresAt: record.session.expiresAt }),
    };
  }
  if (expectedVersion !== "" && record.session.version !== Number(expectedVersion)) {
    return {
      state,
      reply: JSON.stringify({ status: "conflict", actual: record.session.version }),
    };
  }
  if (leaseOwner !== "") {
    const leaseRaw = readString(state, leaseKey);
    if (leaseRaw === undefined) {
      return { state, reply: JSON.stringify({ status: "leaseLost" }) };
    }
    const lease = decodeLease(leaseRaw);
    if (lease.owner !== leaseOwner || lease.until <= now) {
      return { state, reply: JSON.stringify({ status: "leaseLost" }) };
    }
  }

  let next = setString(state, sessionKey, nextRaw, ttl, now);
  if (oldMessage !== "" && oldMessage !== newMessage) {
    next = deleteString(next, `${messagePrefix}${oldMessage}`);
  }
  if (newMessage !== "") {
    next = setString(next, `${messagePrefix}${newMessage}`, record.session.id, ttl, now);
  }
  return { state: next, reply: JSON.stringify({ status: "ok" }) };
};

const applyAcquire = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  const sessionKey = required(keys, 0);
  const leaseKey = required(keys, 1);
  const owner = required(args, 0);
  const ttl = Number(required(args, 1));

  const raw = readString(state, sessionKey);
  if (raw === undefined) {
    return { state, reply: JSON.stringify({ status: "missing" }) };
  }
  const record = decodeRecord(raw);
  if (record.session.status === "closed") {
    return { state, reply: JSON.stringify({ status: "closed" }) };
  }
  if (isExpired(record, now)) {
    return {
      state,
      reply: JSON.stringify({ status: "expired", expiresAt: record.session.expiresAt }),
    };
  }

  const leaseRaw = readString(state, leaseKey);
  if (leaseRaw !== undefined) {
    const lease = decodeLease(leaseRaw);
    if (lease.owner !== owner && lease.until > now) {
      return { state, reply: JSON.stringify({ status: "held" }) };
    }
  }

  const lease: Lease = { owner, until: now + ttl };
  return {
    state: setString(state, leaseKey, encodeLease(lease), ttl, now),
    reply: JSON.stringify({ status: "ok" }),
  };
};

const applyRenew = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  const sessionKey = required(keys, 0);
  const leaseKey = required(keys, 1);
  const owner = required(args, 0);
  const ttl = Number(required(args, 1));

  const raw = readString(state, sessionKey);
  if (raw === undefined) {
    return { state, reply: JSON.stringify({ status: "missing" }) };
  }
  const record = decodeRecord(raw);
  if (record.session.status === "closed") {
    return { state, reply: JSON.stringify({ status: "closed" }) };
  }
  if (isExpired(record, now)) {
    return {
      state,
      reply: JSON.stringify({ status: "expired", expiresAt: record.session.expiresAt }),
    };
  }

  const leaseRaw = readString(state, leaseKey);
  if (leaseRaw === undefined) {
    return { state, reply: JSON.stringify({ status: "lost" }) };
  }
  const lease = decodeLease(leaseRaw);
  if (lease.owner !== owner || lease.until <= now) {
    return { state, reply: JSON.stringify({ status: "lost" }) };
  }

  const next: Lease = { owner, until: now + ttl };
  return {
    state: setString(state, leaseKey, encodeLease(next), ttl, now),
    reply: JSON.stringify({ status: "ok" }),
  };
};

const applyRelease = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
): Applied => {
  const leaseKey = required(keys, 0);
  const owner = required(args, 0);
  const leaseRaw = readString(state, leaseKey);
  if (leaseRaw === undefined) {
    return { state, reply: JSON.stringify({ status: "ok" }) };
  }
  const lease = decodeLease(leaseRaw);
  return {
    state: lease.owner === owner ? deleteString(state, leaseKey) : state,
    reply: JSON.stringify({ status: "ok" }),
  };
};

const applyListActive = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  const indexKey = required(keys, 0);
  const cursor = required(args, 0);
  const limit = Number(required(args, 1));
  const sessionPrefix = required(args, 3);
  const ids = zrangeByLex(state, indexKey, cursor, limit);

  let next = state;
  const sessions: Array<string> = [];
  for (const id of ids) {
    const raw = readString(next, `${sessionPrefix}${id}`);
    if (raw === undefined) {
      next = zrem(next, indexKey, id);
      continue;
    }
    const record = decodeRecord(raw);
    if (isActive(record, now)) sessions.push(raw);
  }

  return {
    state: next,
    reply: JSON.stringify({
      sessions: JSON.stringify(sessions),
      cursor: ids.length === limit ? (ids[ids.length - 1] ?? "") : "",
    }),
  };
};

const applySweep = (
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  const indexKey = required(keys, 0);
  const cursor = required(args, 0);
  const limit = Number(required(args, 1));
  const sessionPrefix = required(args, 3);
  const messagePrefix = required(args, 4);
  const leasePrefix = required(args, 5);
  const ids = zrangeByLex(state, indexKey, cursor, limit);

  let next = state;
  let removed = 0;
  for (const id of ids) {
    const raw = readString(next, `${sessionPrefix}${id}`);
    if (raw === undefined) {
      next = zrem(next, indexKey, id);
      continue;
    }
    const record = decodeRecord(raw);
    if (record.session.status !== "closed" && !isExpired(record, now)) continue;

    const messageId = record.session.message?.id;
    if (messageId !== undefined) {
      next = deleteString(next, `${messagePrefix}${messageId}`);
    }
    next = deleteString(next, `${leasePrefix}${id}`);
    next = deleteString(next, `${sessionPrefix}${id}`);
    next = zrem(next, indexKey, id);
    removed += 1;
  }

  return {
    state: next,
    reply: JSON.stringify({
      removed,
      cursor: ids.length === limit ? (ids[ids.length - 1] ?? "") : "",
    }),
  };
};

const knownScripts = new Set([
  createScript,
  casScript,
  acquireScript,
  renewScript,
  releaseScript,
  listActiveScript,
  sweepScript,
]);

const apply = (
  script: string,
  state: FakeState,
  keys: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  now: number,
): Applied => {
  if (script === createScript) return applyCreate(state, keys, args, now);
  if (script === casScript) return applyCas(state, keys, args, now);
  if (script === acquireScript) return applyAcquire(state, keys, args, now);
  if (script === renewScript) return applyRenew(state, keys, args, now);
  if (script === releaseScript) return applyRelease(state, keys, args);
  if (script === listActiveScript) return applyListActive(state, keys, args, now);
  return applySweep(state, keys, args, now);
};

export interface FakeRedisOptions {
  readonly clock?: (() => number) | undefined;
}

/**
 * An in-memory `RedisLike` that executes the same eight script semantics the
 * real Lua scripts implement. It is intentionally atomic per call and yields
 * before every command so concurrent tests can interleave.
 */
export const makeFakeRedis = (options: FakeRedisOptions = {}): Effect.Effect<RedisLike> =>
  Effect.gen(function* () {
    const clock = options.clock ?? (() => 0);
    const ref = yield* Ref.make<FakeState>(emptyState());

    const get = (key: string): Effect.Effect<Option.Option<string>, RedisCommandError> =>
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        return yield* Ref.modify(ref, (state) => {
          const next = prune(state, clock());
          return [HashMap.get(next.strings, key), next];
        });
      });

    const set = (
      key: string,
      value: string,
      setOptions: { readonly nx?: boolean | undefined; readonly ttlMs?: number | undefined } = {},
    ): Effect.Effect<boolean, RedisCommandError> =>
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        return yield* Ref.modify(ref, (state) => {
          const now = clock();
          const next = prune(state, now);
          if (setOptions.nx === true && HashMap.has(next.strings, key)) {
            return [false, next];
          }
          return [true, setString(next, key, value, setOptions.ttlMs ?? 0, now)];
        });
      });

    const del = (keys: ReadonlyArray<string>): Effect.Effect<number, RedisCommandError> =>
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        return yield* Ref.modify(ref, (state) => {
          const pruned = prune(state, clock());
          const present = keys.filter((key) => HashMap.has(pruned.strings, key)).length;
          const next = keys.reduce((current, key) => deleteString(current, key), pruned);
          return [present, next];
        });
      });

    const evalScript = (
      script: string,
      keys: ReadonlyArray<string>,
      args: ReadonlyArray<string>,
    ): Effect.Effect<string, RedisCommandError> =>
      Effect.gen(function* () {
        if (!knownScripts.has(script)) {
          return yield* commandError("eval", "Unknown Arona Redis script");
        }
        yield* Effect.yieldNow;
        return yield* Ref.modify(ref, (state) => {
          const now = clock();
          const applied = apply(script, prune(state, now), keys, args, now);
          return [applied.reply, applied.state];
        });
      });

    const scan = (
      cursor: string,
      scanOptions: { readonly match: string; readonly count: number },
    ): Effect.Effect<RedisScanPage, RedisCommandError> =>
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        const state = yield* Ref.get(ref);
        const all = [...HashMap.keys(state.strings)].sort().filter((key) => {
          if (scanOptions.match === "*") return true;
          if (scanOptions.match.endsWith("*")) {
            return key.startsWith(scanOptions.match.slice(0, -1));
          }
          return key === scanOptions.match;
        });
        const start = Number.parseInt(cursor, 10);
        const offset = Number.isFinite(start) ? Math.max(0, start) : 0;
        const keys = all.slice(offset, offset + scanOptions.count);
        const next = offset + keys.length < all.length ? String(offset + keys.length) : "0";
        return { cursor: next, keys };
      });

    return {
      get,
      set,
      del,
      eval: evalScript,
      scan,
    };
  });
