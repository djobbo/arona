import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Redacted } from "effect";
import * as Effect from "effect/Effect";

export const Database = Cloudflare.D1.Database("Sessions", {
  migrations: "../../packages/cloudflare/migrations",
});

export const Cache = Cloudflare.KV.Namespace("SessionCache");

export const Api = Cloudflare.Worker("Api", {
  main: "./src/worker.ts",
  compatibility: { flags: ["nodejs_compat"], date: "2026-08-31" },
  env: {
    DB: Database,
    KV: Cache,
    DISCORD_APP_TOKEN: Redacted.make(process.env.DISCORD_APP_TOKEN ?? ""),
    DISCORD_PUBLIC_KEY: process.env.DISCORD_PUBLIC_KEY ?? "",
    BUILD_ID: process.env.BUILD_ID ?? "dev",
  },
});

export type ApiEnv = Cloudflare.InferEnv<typeof Api>;

export default Alchemy.Stack(
  "AronaDiscordAlchemy",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);
