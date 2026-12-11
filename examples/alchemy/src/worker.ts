import { Worker, decodeEnv, type CloudflareRuntime } from "@arona/deploy-cloudflare";
import { D1 } from "@arona/store-cloudflare";
import { bot, makeInteractionReliability, transport, worker } from "@arona/platform-discord/worker";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { counter } from "./counter.ts";
import { Cache, Database } from "./resources.ts";

/** One schema for deploy-time values and request-time decoding. */
const Env = Schema.Struct({
  DISCORD_APP_TOKEN: Schema.Redacted(Schema.String),
  DISCORD_PUBLIC_KEY: Schema.String,
  BUILD_ID: Schema.optional(Schema.String),
});

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`Missing ${name}`);
  return value;
};

const env = {
  DISCORD_APP_TOKEN: Redacted.make(requireEnv("DISCORD_APP_TOKEN")),
  DISCORD_PUBLIC_KEY: requireEnv("DISCORD_PUBLIC_KEY"),
  BUILD_ID: process.env["BUILD_ID"] ?? "dev",
};

const alchemyBot = bot({
  name: "alchemy",
  commands: [counter],
});

/**
 * Built once per isolate so dedupe and the admission gate survive across
 * requests. The Worker runtime has no shutdown hook, so the drain is only used
 * when a caller provides it explicitly.
 */
const reliability = Effect.runSync(makeInteractionReliability());

/** Decodes the runtime bindings once per Worker module. */
const app = (runtime: CloudflareRuntime) =>
  Effect.gen(function* () {
    const values = yield* decodeEnv(Env, runtime).pipe(Effect.orDie);
    const db = runtime.DB;
    if (db === undefined) {
      return yield* Effect.die("Missing DB binding");
    }
    return worker(alchemyBot, {
      transport: transport.http({ token: values.DISCORD_APP_TOKEN }),
      store: D1.layer(db, { migrate: false }),
      runtime: FetchHttpClient.layer,
      publicKey: values.DISCORD_PUBLIC_KEY,
      build: Option.fromNullishOr(values.BUILD_ID),
      reliability,
    });
  });

const layer = (runtime: CloudflareRuntime) =>
  Layer.unwrap(Effect.map(app(runtime), (result) => result.layer));

const fetch = (request: Request, runtime: CloudflareRuntime) =>
  Effect.flatMap(app(runtime), (result) => result.fetch(request));

export default Worker("Api", {
  main: import.meta.url,
  database: Database,
  cache: Cache,
  env,
  layer,
  fetch,
  compatibility: { flags: ["nodejs_compat"], date: "2026-08-31" },
});
