/// <reference types="node" />
import { storeError } from "@arona/core";
import { describeStoreConformance } from "@arona/store-conformance";
import { Effect, FileSystem } from "effect";
import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { migrationsDir } from "../migrations.ts";
import { make, migrate, open } from "../postgres.ts";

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

const describeIfPostgres = (name: string, body: () => void): void => {
  if (url === "") {
    describe(name, () => {
      it.effect.skip(
        "skipped: set ARONA_TEST_POSTGRES_URL to run the PostgreSQL conformance suite",
        () => Effect.void,
      );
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
        return {
          store: make(client, clock),
          reset: client`TRUNCATE arona_message_sessions`.pipe(
            Effect.asVoid,
            Effect.mapError((cause) => storeError("Could not reset the session table", cause)),
          ),
        };
      }),
    numRuns: 40,
  });
});

describe("@arona/store-postgres migrations", () => {
  it.effect("ships the session schema migrations", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      expect(yield* fs.exists(`${migrationsDir}/0001_message_sessions.sql`)).toBe(true);
      expect(yield* fs.exists(`${migrationsDir}/0002_session_leases.sql`)).toBe(true);
      expect(yield* fs.exists(`${migrationsDir}/0003_session_timers.sql`)).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
