import { createRequire } from "node:module";
import type { D1DatabaseLike, D1StatementLike, KVNamespaceLike } from "./types";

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

  async first<T = unknown>(): Promise<T | null> {
    return (this.#db.prepare(this.#sql).get(...(this.#values as never[])) as T) ?? null;
  }

  async run() {
    const result = this.#db.prepare(this.#sql).run(...(this.#values as never[]));
    return { success: true, meta: { changes: Number(result.changes) } };
  }

  async all<T = unknown>() {
    return { results: this.#db.prepare(this.#sql).all(...(this.#values as never[])) as T[] };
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

  async get<T = unknown>(key: string, type?: "text" | "json"): Promise<T | null> {
    const value = this.values.get(key);
    if (value === undefined) return null;
    return (type === "json" ? JSON.parse(value) : value) as T;
  }

  async put(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }

  async list(options?: { readonly prefix?: string | undefined }) {
    const keys = [...this.values.keys()]
      .filter((key) => key.startsWith(options?.prefix ?? ""))
      .map((name) => ({ name }));
    return { keys, list_complete: true };
  }
}
