import { Telemetry } from "@arona/core";
import { Config, Effect, Option, Redacted } from "effect";
import { AronaDiscordClient } from "@arona/discord";
import { Events, GatewayIntentBits } from "discord.js";
import { rickAndMortySearch } from "./commands/rick-and-morty";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
    nodeEnv: Config.String("NODE_ENV").pipe(Config.withDefault("development")),
  }),
);

if (config.nodeEnv !== "production") {
  Telemetry.install(Telemetry.create({ console: true }));
}

const client = new AronaDiscordClient({
  token: Redacted.value(config.token),
  clientId: config.clientId,
  devGuildId: Option.getOrUndefined(config.devGuildId),
  intents: [GatewayIntentBits.Guilds],
});

client.once(Events.ClientReady, () => {
  console.log(`🚀 Logged in as ${client.user?.tag}`);
});

client.addCommands([rickAndMortySearch]);
await client.login();
