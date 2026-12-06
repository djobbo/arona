/// <reference types="node" />
import { existsSync } from "node:fs";
import path from "node:path";
import { storeError } from "@arona/core";
import { describeStoreConformance } from "@arona/store-conformance";
import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { describe, expect, it } from "vite-plus/test";
import { migrationsDir } from "../migrations";
import { migrate, open, make } from "../postgres";

/**
 * Integration conformance runs only when a PostgreSQL server is provided.
 *
 * `docker compose up -d postgres` in `examples/production`, then:
 *
 * ```sh
 * ARONA_TEST_POSTGRES_URL=postgres://arona:arona@localhost:5432/arona vp test
 * ```
 */
const url = (process.env["ARONA_TEST_POSTGRES_URL"] ?? "").trim();

let activeClient: SqlClient.SqlClient | undefined;

const describeIfPostgres = (name: string, body: () => void): void => {
  if (url === "") {
    describe(name, () => {
      it("skipped: set ARONA_TEST_POSTGRES_URL to run the PostgreSQL conformance suite", () => {
        expect(url).toBe("");
      });
    });
    return;
  }
  describe(name, body);
};

describeIfPostgres("@arona/store-postgres", () => {
  describeStoreConformance("@arona/store-postgres", {
    open: (clock) =>
      Effect.gen(function* () {
        const client = yield* open({ url });
        yield* migrate(client);
        activeClient = client;
        return make(client, clock);
      }),
    reset: () =>
      Effect.gen(function* () {
        const client = activeClient;
        if (client === undefined) {
          return yield* Effect.die(new Error("The PostgreSQL conformance store is not open"));
        }
        yield* client`TRUNCATE arona_message_sessions`.pipe(
          Effect.mapError((cause) => storeError("Could not reset the session table", cause)),
        );
      }),
    numRuns: 40,
  });
});

describeIfPostgres("@arona/store-postgres migrations", () => {
  it("ships the session schema migrations", () => {
    expect(existsSync(path.join(migrationsDir, "0001_message_sessions.sql"))).toBe(true);
    expect(existsSync(path.join(migrationsDir, "0002_session_leases.sql"))).toBe(true);
  });
});
