import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient, type Statement } from "effect/sql";
import { storeError, type StoreError } from "./errors";
import { Manifest, type PackageRelease } from "./manifest";
import { MarketplaceStore, type MarketplaceStoreShape } from "./store";

/**
 * A SQL adapter written against `effect/sql`'s `SqlClient`, not a driver.
 *
 * The statements stay inside the portable subset shared by the SQLite/D1 and
 * Postgres dialects: plain column types, a composite primary key, `ON CONFLICT`
 * upserts, and tagged-template parameters so each driver renders its own
 * placeholders. Supply a client from `@effect/sql-sqlite-node`,
 * `@effect/sql-d1`, `@effect/sql-pg` or any other Effect SQL driver.
 */

const TABLE = "arona_marketplace_packages";
const INDEXES = [
  `CREATE INDEX IF NOT EXISTS ${TABLE}_kind ON ${TABLE} (kind)`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_publisher ON ${TABLE} (publisher)`,
];
const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS ${TABLE} (
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  kind TEXT NOT NULL,
  publisher TEXT NOT NULL,
  manifest TEXT NOT NULL,
  published_at TEXT NOT NULL,
  PRIMARY KEY (name, version)
)`;

const manifestJson = Schema.fromJsonString(Manifest);

interface Row {
  readonly manifest: string;
  readonly published_at: string;
}

const decodeRow = (row: Row): Effect.Effect<PackageRelease, StoreError> =>
  Schema.decodeEffect(manifestJson)(row.manifest).pipe(
    Effect.map((manifest) => ({ manifest, publishedAt: row.published_at })),
    Effect.mapError((cause) => storeError("Marketplace row failed to decode", cause)),
  );

const run = <A extends object>(
  statement: Statement.Statement<A>,
  operation: string,
): Effect.Effect<ReadonlyArray<A>, StoreError> =>
  statement.pipe(
    Effect.mapError((cause) => storeError(`Marketplace SQL ${operation} failed`, cause)),
  );

export interface SqlStoreOptions {
  /** Apply the schema on `make`. Defaults to true; the DDL is idempotent. */
  readonly migrate?: boolean | undefined;
}

/** Applies the marketplace schema. Safe to run on every startup. */
export const migrateSqlMarketplaceStore = (
  client: SqlClient.SqlClient,
): Effect.Effect<void, StoreError> =>
  Effect.gen(function* () {
    yield* run(client.unsafe(CREATE_TABLE), "migrate");
    for (const statement of INDEXES) yield* run(client.unsafe(statement), "migrate");
  });

/** Builds the store over an existing Effect SQL client. */
export const makeSqlStore = (
  client: SqlClient.SqlClient,
  options: SqlStoreOptions = {},
): Effect.Effect<MarketplaceStoreShape, StoreError> =>
  Effect.gen(function* () {
    if (options.migrate !== false) yield* migrateSqlMarketplaceStore(client);

    const table = client(TABLE);

    const put = (release: PackageRelease): Effect.Effect<void, StoreError> =>
      run(
        client`
          INSERT INTO ${table} (name, version, kind, publisher, manifest, published_at)
          VALUES (
            ${release.manifest.name},
            ${release.manifest.version},
            ${release.manifest.kind},
            ${release.manifest.publisher.id},
            ${JSON.stringify(release.manifest)},
            ${release.publishedAt}
          )
          ON CONFLICT (name, version) DO UPDATE SET
            kind = ${release.manifest.kind},
            publisher = ${release.manifest.publisher.id},
            manifest = ${JSON.stringify(release.manifest)},
            published_at = ${release.publishedAt}
        `,
        "put",
      ).pipe(Effect.asVoid);

    const get = (
      name: string,
      version: string,
    ): Effect.Effect<Option.Option<PackageRelease>, StoreError> =>
      run(
        client<Row>`
          SELECT manifest, published_at FROM ${table}
          WHERE name = ${name} AND version = ${version}
        `,
        "get",
      ).pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.succeedNone : decodeRow(rows[0]).pipe(Effect.asSome),
        ),
      );

    const versions = (name: string): Effect.Effect<ReadonlyArray<PackageRelease>, StoreError> =>
      run(
        client<Row>`
          SELECT manifest, published_at FROM ${table} WHERE name = ${name}
        `,
        "versions",
      ).pipe(Effect.flatMap((rows) => Effect.forEach(rows, decodeRow)));

    const all: Effect.Effect<ReadonlyArray<PackageRelease>, StoreError> = run(
      client<Row>`SELECT manifest, published_at FROM ${table}`,
      "all",
    ).pipe(Effect.flatMap((rows) => Effect.forEach(rows, decodeRow)));

    const remove = (name: string, version: string): Effect.Effect<boolean, StoreError> =>
      get(name, version).pipe(
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.succeed(false)
            : run(
                client`
                  DELETE FROM ${table} WHERE name = ${name} AND version = ${version}
                `,
                "remove",
              ).pipe(Effect.as(true)),
        ),
      );

    return { put, get, versions, all, remove };
  });

/** A layer for a SQL-backed store over an existing client. */
export const sqlMarketplaceStoreLayer = (
  client: SqlClient.SqlClient,
  options: SqlStoreOptions = {},
): Layer.Layer<MarketplaceStore, StoreError> =>
  Layer.effect(MarketplaceStore, makeSqlStore(client, options));
