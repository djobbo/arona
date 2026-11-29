import { commandSummaries, reloadCommands } from "@arona/discord";
import { Config, Effect, Option, Redacted } from "effect";
import { counter } from "./commands/counter.ts";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  }),
);

console.log(`Registering ${commandSummaries([counter]).join(", ")}`);

await reloadCommands({
  token: Redacted.value(config.token),
  clientId: config.clientId,
  ...(Option.isNone(config.devGuildId) ? {} : { devGuildId: config.devGuildId.value }),
  commands: [counter],
});
