import { MessageSessionStore } from "@arona/core";
import { layerFileNode } from "@arona/core/node";
import { createInteractionsHandler } from "@arona/discord";
import { DiscordRest } from "@arona/discord";
import { DiscordWorkerClient } from "@arona/discord/worker";
import { Config, Effect, Layer, Redacted } from "effect";
import { counter } from "./commands/counter.ts";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
    sessionDir: Config.String("ARONA_SESSION_DIR").pipe(Config.withDefault("./.arona/sessions")),
    build: Config.String("BUILD_ID").pipe(Config.withDefault("dev")),
  }),
);

// Local demo only. A real serverless deployment needs a shared durable store.
const sessions = Effect.runSync(
  MessageSessionStore.pipe(Effect.provide(layerFileNode(config.sessionDir))),
);

export const token = Redacted.value(config.token);

export const clientLayer = DiscordWorkerClient.layer({
  sessions,
  build: config.build,
  commands: [counter],
});

export const restLayer = DiscordRest.layer({ token });

/**
 * The Effect handler to export from a Vercel/Cloudflare/Node route.
 *
 * Inline mode keeps modals working. Set `defer: true` and a `background` hook
 * when the work may exceed Discord's three-second acknowledgement deadline.
 */
export const handle = (request: Request) =>
  Effect.gen(function* () {
    const client = yield* DiscordWorkerClient;
    return yield* createInteractionsHandler({
      client,
      publicKey: config.publicKey,
    })(request);
  });
