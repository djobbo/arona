/// <reference types="node" />
import type { MessageSession, MessageSessionStoreShape } from "@arona/core";
import { Cause, Effect, Option } from "effect";
import { createRequire } from "node:module";
import { describe, expect, it } from "vite-plus/test";
import { d1SessionStore, migrateD1 } from "./d1";
import { kvSessionStore } from "./kv";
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

class SqliteD1 implements D1DatabaseLike {
  readonly db = new DatabaseSync(":memory:");

  prepare(query: string): D1StatementLike {
    return new SqliteStatement(this.db, query);
  }
}

class MemoryKV implements KVNamespaceLike {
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

const session = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  state: { "/Counter": { count: 0 } },
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
});

const lifecycle = (store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    const id = "session-1";
    yield* store.create(session(id));

    const found = yield* store.get(id);
    expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });

    const updated = yield* store.update(id, 0, (current) => ({
      ...current,
      status: "active",
      props: { message: "updated" },
    }));
    expect(updated.version).toBe(1);

    const conflict = yield* Effect.exit(
      store.update(id, 0, (current) => ({ ...current, props: { message: "stale" } })),
    );
    expect(conflict._tag).toBe("Failure");
    if (conflict._tag === "Failure") {
      expect(Option.getOrUndefined(Cause.findErrorOption(conflict.cause))).toMatchObject({
        _tag: "SessionConflict",
      });
    }

    const withState = yield* store.setState(id, 1, { "/Counter": { count: 1 } });
    expect(withState.version).toBe(1);

    const attached = yield* store.attachMessage(id, {
      id: "message-1",
      channelId: "channel-1",
    });
    expect(attached.message?.id).toBe("message-1");

    const byMessage = yield* store.findByMessage("message-1");
    expect(Option.getOrUndefined(byMessage)).toBe(id);

    expect((yield* store.listActive()).length).toBe(1);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    expect(Option.getOrUndefined(yield* store.get(id))?.status).toBe("closed");

    expect(yield* store.sweep(Date.now())).toBe(1);
    expect(Option.isNone(yield* store.get(id))).toBe(true);
  });

describe("@arona/cloudflare", () => {
  it("runs the session lifecycle on D1 SQLite", async () => {
    const db = new SqliteD1();
    await Effect.runPromise(migrateD1(db));
    await Effect.runPromise(lifecycle(d1SessionStore(db)));
  });

  it("runs the session lifecycle on a KV namespace", async () => {
    await Effect.runPromise(lifecycle(kvSessionStore(new MemoryKV())));
  });
});
