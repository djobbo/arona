import { registerWorkerCommands } from "@arona/discord/worker";
import { counter } from "./counter.ts";

const token = process.env.DISCORD_APP_TOKEN;
const applicationId = process.env.DISCORD_APP_ID;
const guildId = process.env.DISCORD_DEV_GUILD_ID;

if (token === undefined || applicationId === undefined) {
  throw new Error("Set DISCORD_APP_TOKEN and DISCORD_APP_ID before registering commands.");
}
if (counter.json === undefined) {
  throw new Error("The counter command has no registration JSON");
}

await registerWorkerCommands({
  applicationId,
  token,
  ...(guildId === undefined ? {} : { guildId }),
  commands: [counter.json],
});

console.log("Registered the counter command");
