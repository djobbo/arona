import { Worker } from "@arona/platform-discord-alchemy";
import { Redacted } from "effect";
import { counter } from "./counter.ts";
import { Cache, Database } from "./resources.ts";

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`Missing ${name}`);
  return value;
};

const env = {
  token: Redacted.make(requireEnv("DISCORD_APP_TOKEN")),
  publicKey: requireEnv("DISCORD_PUBLIC_KEY"),
  build: process.env["BUILD_ID"] ?? "dev",
};

export default Worker("Api", {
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
