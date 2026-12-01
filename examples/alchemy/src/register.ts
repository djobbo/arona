import { DiscordRest, registerWorkerCommands } from "@arona/platform-discord/worker";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect } from "effect";
import { counter } from "./counter.ts";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    applicationId: Config.String("DISCORD_APP_ID"),
    guildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  if (counter.json === undefined) {
    return yield* Effect.die(new Error("The counter command has no registration JSON"));
  }

  yield* registerWorkerCommands({
    applicationId: config.applicationId,
    guildId: config.guildId,
    commands: [counter.json],
  }).pipe(Effect.provide(DiscordRest.layerFetch({ token: config.token })));

  yield* Effect.log("Registered the counter command");
});

NodeRuntime.runMain(program);
