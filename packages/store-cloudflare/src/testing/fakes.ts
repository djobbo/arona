// traits-ignore-file effect-native-apis-only: the fakes implement Cloudflare's Promise-based D1 and KV bindings for tests.
import { createRequire } from "node:module";
import type { D1DatabaseLike, D1StatementLike, KVNamespaceLike } from "../types";

interface SqliteDatabase {
  prepare(query: string): {
    get(...values: ReadonlyArray<unknown>): unknown;
    run(...values: ReadonlyArray<unknown>): { changes: number | bigint };
    all(...values: ReadonlyArray<unknown>): ReadonlyArray<unknown>;
  };
}

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

type SqlInputValue = null | number | bigint | string | Uint8Array;

const toSqlInputValue = (value: unknown): SqlInputValue => {
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new TypeError(`Unsupported SQLite value: ${typeof value}`);
};

const sqlValues = (values: ReadonlyArray<unknown>): ReadonlyArray<SqlInputValue> =>
  values.map(toSqlInputValue);

const asRow = <T>(value: unknown): T => {
  if (value === undefined) throw new TypeError("Expected a SQLite row");
  return value as T;
};

const asRows = <T>(value: ReadonlyArray<unknown>): T[] => {
  if (!Array.isArray(value)) throw new TypeError("Expected SQLite rows");
  return value as T[];
};

class SqliteStatement implements D1StatementLike {
  readonly #db: SqliteDatabase;
  readonly #sql: string;
  readonly #values: ReadonlyArray<unknown>;

  constructor(db: SqliteDatabase, sql: string, values: ReadonlyArray<unknown> = []) {
    this.#db = db;
    this.#sql = sql;
    this.#values = values;
  }

  bind(...values: ReadonlyArray<unknown>): D1StatementLike {
    return new SqliteStatement(this.#db, this.#sql, values);
  }

  first<T = unknown>(): Promise<T | null> {
    const row = this.#db.prepare(this.#sql).get(...sqlValues(this.#values));
    return Promise.resolve(row === undefined ? null : asRow<T>(row));
  }

  run() {
    const result = this.#db.prepare(this.#sql).run(...sqlValues(this.#values));
    return Promise.resolve({ success: true, meta: { changes: Number(result.changes) } });
  }

  all<T = unknown>() {
    const rows = this.#db.prepare(this.#sql).all(...sqlValues(this.#values));
    return Promise.resolve({ results: asRows<T>(rows) });
  }
}

/** A D1-compatible in-memory SQLite database for tests. */
export class SqliteD1 implements D1DatabaseLike {
  readonly db = new DatabaseSync(":memory:");

  prepare(query: string): D1StatementLike {
    return new SqliteStatement(this.db, query);
  }
}

/** A strongly-consistent KV fake. Real KV is eventually consistent. */
export class MemoryKV implements KVNamespaceLike {
  readonly values = new Map<string, string>();

  get<T = unknown>(key: string, type?: "text" | "json"): Promise<T | null> {
    const value = this.values.get(key);
    if (value === undefined) return Promise.resolve(null);
    return Promise.resolve((type === "json" ? JSON.parse(value) : value) as T);
  }

  put(key: string, value: string): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }

  list(options?: {
    readonly prefix?: string | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
  }) {
    const names = [...this.values.keys()]
      .filter((key) => key.startsWith(options?.prefix ?? ""))
      .sort();
    const after = options?.cursor;
    const remaining = after === undefined ? names : names.filter((name) => name > after);
    const page = remaining.slice(0, options?.limit ?? remaining.length);
    const complete = page.length === remaining.length;
    const last = page[page.length - 1];
    return Promise.resolve({
      keys: page.map((name) => ({ name })),
      list_complete: complete,
      ...(complete || last === undefined ? {} : { cursor: last }),
    });
  }
}
