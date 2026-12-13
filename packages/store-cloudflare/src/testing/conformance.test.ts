import { describeStoreConformanceAgainst } from "@arona/store-conformance";
import { Effect } from "effect";
import { D1, KV } from "../index";
import { MemoryKV, SqliteD1 } from "./fakes";

/**
 * D1 and KV are the two storage shapes behind the Cloudflare adapter. Both
 * prove the same contract in one suite, so a closed-session guard or pagination
 * fix added to one cannot silently miss the other.
 */
describeStoreConformanceAgainst("@arona/store-cloudflare", {
  candidates: [
    {
      label: "d1",
      open: (clock) =>
        Effect.gen(function* () {
          const client = yield* D1.open(new SqliteD1());
          yield* D1.migrate(client);
          return { store: D1.make(client, clock) };
        }),
    },
    {
      label: "kv",
      open: (clock) => Effect.succeed({ store: KV.make(new MemoryKV(), clock) }),
    },
  ],
  numRuns: 40,
});
