import { registerWorkerCommands } from "@arona/discord/worker";
import { Config, Effect, Option, Redacted } from "effect";
import { counter } from "./counter.ts";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    applicationId: Config.String("DISCORD_APP_ID"),
    guildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  }),
);

if (counter.json === undefined) {
  throw new Error("The counter command has no registration JSON");
}

await registerWorkerCommands({
  applicationId: config.applicationId,
  token: Redacted.value(config.token),
  ...(Option.isNone(config.guildId) ? {} : { guildId: config.guildId.value }),
  commands: [counter.json],
});

console.log("Registered the counter command");
