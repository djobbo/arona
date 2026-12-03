import {
  applySqlSessionSchema,
  MessageSessionStore,
  nowMillis,
  sqlSessionStore,
  type SessionStoreError,
  type StrongMessageSessionStore,
} from "@arona/core";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect, Layer, type Scope } from "effect";
import { SqlClient } from "effect/sql";
import type { D1DatabaseLike } from "./types";

type D1Database = D1Client.D1ClientConfig["db"];

/**
 * The D1 adapter types the binding as Cloudflare's `D1Database`. Arona keeps a
 * structural subset so a Worker never needs the workers types, and this
 * assertion is the single place that bridges the two.
 */
const bindingOf = (db: D1DatabaseLike): D1Database => db as D1Database;

/** Opens a scoped Effect SQL client for a D1 binding. */
export const open = (db: D1DatabaseLike): Effect.Effect<SqlClient.SqlClient, never, Scope.Scope> =>
  Layer.build(D1Client.layer({ db: bindingOf(db) }).pipe(Layer.orDie)).pipe(
    Effect.map((context) => Context.get(context, SqlClient.SqlClient)),
  );

/**
 * Applies the store schema. Safe to run on every startup.
 *
 * D1 cannot run transactions, so it uses the idempotent schema path until
 * `Migrator` accepts a non-transactional client.
 */
export const migrate = applySqlSessionSchema;

/** The D1-backed session store for an open Effect SQL client. */
export const make = (
  client: SqlClient.SqlClient,
  clock: () => number = nowMillis,
): StrongMessageSessionStore => sqlSessionStore(client, clock);

/** A Layer for an already-open D1 client. */
export const layerFrom = (
  client: SqlClient.SqlClient,
  options: { readonly migrate?: boolean; readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.effect(
    MessageSessionStore,
    (options.migrate === true ? migrate(client) : Effect.void).pipe(
      Effect.as(make(client, options.clock ?? nowMillis)),
    ),
  );

/** A Layer for the D1-backed store. */
export const layer = (
  db: D1DatabaseLike,
  options: { readonly migrate?: boolean; readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.effect(
    MessageSessionStore,
    Effect.gen(function* () {
      const client = yield* SqlClient.SqlClient;
      if (options.migrate !== false) yield* migrate(client);
      return make(client, options.clock ?? nowMillis);
    }),
  ).pipe(Layer.provide(D1Client.layer({ db: bindingOf(db) }).pipe(Layer.orDie)));
