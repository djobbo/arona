import { Effect, HashMap, Option, Ref } from "effect";
import {
  tenancyVersionConflict,
  type TenancyStoreError,
  type TenancyVersionConflict,
} from "./errors";
import {
  pageLimit,
  type AuditPage,
  type AuditRecord,
  type TenantKey,
  type TenantPage,
  type TenantPageOptions,
  type TenantRecord,
} from "./schema";

/**
 * One atomic compare-and-set write.
 *
 * `expectedVersion: null` means "create": the commit fails with a version
 * conflict when a record already exists. `audit` is appended in the same
 * transaction as the record, so history never describes a write that did not
 * happen.
 */
export interface TenantChange {
  readonly key: TenantKey;
  readonly expectedVersion: number | null;
  readonly record: TenantRecord;
  /** The audit entries to append atomically with the record. */
  readonly audit: ReadonlyArray<AuditRecord>;
}

/** One atomic delete. Audit history is retained after the record is gone. */
export interface TenantRemoval {
  readonly key: TenantKey;
  readonly expectedVersion: number;
  /** The audit entries to append atomically with the delete. */
  readonly audit: ReadonlyArray<AuditRecord>;
}

/**
 * The storage contract behind {@link TenantStore}.
 *
 * Adapters move one aggregate per tenant plus its audit log. Tenant policy
 * (versioning, defaults, retries, validation) lives once in the store, so a
 * SQL adapter is a small translation layer rather than a second implementation.
 *
 * Requirements for an adapter:
 *
 * - `load` is a primary-key read. It should be O(1), never a scan.
 * - `commit` and `remove` compare the stored `version` with `expectedVersion`
 *   and write both the record and the audit entries atomically. Use one SQL
 *   transaction or a conditional write. Fail with
 *   `tenancyVersionConflict(key, expected, actual)` when the version moved.
 * - `page` returns records ordered by ascending key, strictly after `cursor`,
 *   at most `pageLimit(options.limit)` rows, with the next cursor present only
 *   when another page may exist. An implementation is
 *   `WHERE key > cursor ORDER BY key LIMIT limit + 1`.
 * - `audit` returns entries oldest first for one tenant, bounded the same way.
 *   Audit rows outlive the tenant record.
 * - Never store secret values. {@link SecretRef} is a pointer, not a payload.
 */
export interface TenancyAdapterShape {
  /** A short adapter name for diagnostics. */
  readonly name: string;
  load(key: TenantKey): Effect.Effect<Option.Option<TenantRecord>, TenancyStoreError>;
  commit(change: TenantChange): Effect.Effect<void, TenancyStoreError | TenancyVersionConflict>;
  remove(removal: TenantRemoval): Effect.Effect<void, TenancyStoreError | TenancyVersionConflict>;
  page(options: TenantPageOptions): Effect.Effect<TenantPage, TenancyStoreError>;
  audit(key: TenantKey, options: TenantPageOptions): Effect.Effect<AuditPage, TenancyStoreError>;
}

interface MemoryState {
  readonly records: HashMap.HashMap<TenantKey, TenantRecord>;
  readonly audits: HashMap.HashMap<TenantKey, ReadonlyArray<AuditRecord>>;
}

const emptyMemory = (): MemoryState => ({
  records: HashMap.empty(),
  audits: HashMap.empty(),
});

type WriteOutcome = Option.Option<TenancyVersionConflict>;

/** Writes one record when the version matches, atomically with its audit. */
const writeRecord = (
  state: MemoryState,
  change: TenantChange,
): readonly [WriteOutcome, MemoryState] => {
  const current = Option.getOrUndefined(HashMap.get(state.records, change.key));
  if (change.expectedVersion === null && current !== undefined) {
    return [Option.some(tenancyVersionConflict(change.key, 0, current.version)), state];
  }
  if (change.expectedVersion !== null) {
    const actual = current?.version;
    if (actual !== change.expectedVersion) {
      return [
        Option.some(tenancyVersionConflict(change.key, change.expectedVersion, actual ?? 0)),
        state,
      ];
    }
  }
  const audit = Option.getOrUndefined(HashMap.get(state.audits, change.key)) ?? [];
  return [
    Option.none(),
    {
      records: HashMap.set(state.records, change.key, change.record),
      audits: HashMap.set(state.audits, change.key, [...audit, ...change.audit]),
    },
  ];
};

/** Deletes one record when the version matches, keeping the audit log. */
const deleteRecord = (
  state: MemoryState,
  removal: TenantRemoval,
): readonly [WriteOutcome, MemoryState] => {
  const current = Option.getOrUndefined(HashMap.get(state.records, removal.key));
  if (current === undefined) return [Option.none(), state];
  if (current.version !== removal.expectedVersion) {
    return [
      Option.some(tenancyVersionConflict(removal.key, removal.expectedVersion, current.version)),
      state,
    ];
  }
  const audit = Option.getOrUndefined(HashMap.get(state.audits, removal.key)) ?? [];
  return [
    Option.none(),
    {
      records: HashMap.remove(state.records, removal.key),
      audits: HashMap.set(state.audits, removal.key, [...audit, ...removal.audit]),
    },
  ];
};

/**
 * Options for the in-process adapter.
 *
 * `name` only shows up in diagnostics; two adapters never share state because
 * each call creates its own `Ref`.
 */
export interface MemoryAdapterOptions {
  readonly name?: string | undefined;
}

/**
 * An in-process adapter for tests and single-process bots.
 *
 * Listings sort the key set; a SQL adapter must page in the database instead.
 * The adapter is safe for concurrent callers because every mutation is one
 * `Ref.modify`.
 */
export const memoryAdapter = (
  options: MemoryAdapterOptions = {},
): Effect.Effect<TenancyAdapterShape> =>
  Effect.gen(function* () {
    const ref = yield* Ref.make<MemoryState>(emptyMemory());

    const load = (
      key: TenantKey,
    ): Effect.Effect<Option.Option<TenantRecord>, TenancyStoreError> =>
      Ref.get(ref).pipe(Effect.map((state) => HashMap.get(state.records, key)));

    const commit = (
      change: TenantChange,
    ): Effect.Effect<void, TenancyStoreError | TenancyVersionConflict> =>
      Effect.gen(function* () {
        const outcome = yield* Ref.modify(ref, (state): readonly [WriteOutcome, MemoryState] =>
          writeRecord(state, change),
        );
        if (Option.isSome(outcome)) return yield* outcome.value;
      });

    const remove = (
      removal: TenantRemoval,
    ): Effect.Effect<void, TenancyStoreError | TenancyVersionConflict> =>
      Effect.gen(function* () {
        const outcome = yield* Ref.modify(ref, (state): readonly [WriteOutcome, MemoryState] =>
          deleteRecord(state, removal),
        );
        if (Option.isSome(outcome)) return yield* outcome.value;
      });

    const page = (options: TenantPageOptions): Effect.Effect<TenantPage, TenancyStoreError> =>
      Ref.get(ref).pipe(
        Effect.map((state) => {
          const limit = pageLimit(options.limit);
          const keys = Array.from(HashMap.keys(state.records)).sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0,
          );
          const cursor = options.cursor;
          const remaining =
            cursor === undefined ? keys : keys.filter((key) => key > cursor);
          const slice = remaining.slice(0, limit);
          const tenants = slice.flatMap((key) => {
            const record = Option.getOrUndefined(HashMap.get(state.records, key));
            return record === undefined ? [] : [record];
          });
          const next = remaining.length > limit ? slice.at(-1) : undefined;
          return next === undefined ? { tenants } : { tenants, cursor: next };
        }),
      );

    const audit = (
      key: TenantKey,
      options: TenantPageOptions,
    ): Effect.Effect<AuditPage, TenancyStoreError> =>
      Ref.get(ref).pipe(
        Effect.map((state) => {
          const limit = pageLimit(options.limit);
          const entries = Option.getOrUndefined(HashMap.get(state.audits, key)) ?? [];
          const parsed = options.cursor === undefined ? 0 : Number.parseInt(options.cursor, 10);
          const offset = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
          const slice = entries.slice(offset, offset + limit);
          const next = entries.length > offset + limit ? String(offset + limit) : undefined;
          return next === undefined ? { entries: slice } : { entries: slice, cursor: next };
        }),
      );

    return {
      name: options.name ?? "memory",
      load,
      commit,
      remove,
      page,
      audit,
    };
  });
