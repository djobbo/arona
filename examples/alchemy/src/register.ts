import { DiscordRest, registerWorkerCommands } from "@arona/discord/worker";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Option, Redacted } from "effect";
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
    ...(Option.isNone(config.guildId) ? {} : { guildId: config.guildId.value }),
    commands: [counter.json],
  }).pipe(Effect.provide(DiscordRest.layer({ token: Redacted.value(config.token) })));

  yield* Effect.log("Registered the counter command");
});

NodeRuntime.runMain(program);
