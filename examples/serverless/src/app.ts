import { MessageSessionStore } from "@arona/core";
import { layerFileNode } from "@arona/core/node";
import { AronaDiscordClient, createInteractionsHandler } from "@arona/discord";
import { Config, Effect, Redacted } from "effect";
import { counter } from "./commands/counter.ts";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
    sessionDir: Config.String("ARONA_SESSION_DIR").pipe(Config.withDefault("./.arona/sessions")),
    build: Config.String("BUILD_ID").pipe(Config.withDefault("dev")),
  }),
);

// Local demo only. A real serverless deployment needs a shared durable store.
const sessions = await Effect.runPromise(
  Effect.gen(function* () {
    return yield* MessageSessionStore;
  }).pipe(Effect.provide(layerFileNode(config.sessionDir))),
);

const token = Redacted.value(config.token);
export const client = new AronaDiscordClient({
  token,
  clientId: config.clientId,
  intents: [],
  sessions,
  build: config.build,
}).addCommands([counter]);

/**
 * The Fetch handler to export from a Vercel/Cloudflare/Node route.
 *
 * Inline mode keeps modals working. Set `defer: true` and a `background` hook
 * when the work may exceed Discord's three-second acknowledgement deadline.
 */
export const handler = createInteractionsHandler({
  client,
  publicKey: config.publicKey,
  token,
});
