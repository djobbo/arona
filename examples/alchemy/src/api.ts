import { Discord } from "@arona/alchemy";
import { Config, Effect } from "effect";
import { counter } from "./counter.ts";
import { Cache, Database } from "./resources.ts";

const env = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
    build: Config.String("BUILD_ID").pipe(Config.withDefault("dev")),
  }),
);

export default Discord.Cloudflare.Worker("Api", {
  main: import.meta.url,
  database: Database,
  cache: Cache,
  commands: [counter],
  env: {
    DISCORD_APP_TOKEN: env.token,
    DISCORD_PUBLIC_KEY: env.publicKey,
    BUILD_ID: env.build,
  },
  compatibility: { flags: ["nodejs_compat"], date: "2026-08-31" },
});
