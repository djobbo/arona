import { MessageSessionStore } from "@arona/core";
import { layerFileNode } from "@arona/core/node";
import { createInteractionsHandler } from "@arona/platform-discord";
import { DiscordRest } from "@arona/platform-discord";
import { DiscordWorkerClient } from "@arona/platform-discord/worker";
import { Config, Effect } from "effect";
import { counter } from "./counter.ts";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
    sessionDir: Config.String("ARONA_SESSION_DIR").pipe(Config.withDefault("./.arona/sessions")),
    build: Config.option(Config.String("BUILD_ID")),
  }),
);

// Local demo only. A real serverless deployment needs a shared durable store.
const sessions = Effect.runSync(
  MessageSessionStore.pipe(Effect.provide(layerFileNode(config.sessionDir))),
);

export const clientLayer = DiscordWorkerClient.layer({
  sessions,
  build: config.build,
  commands: [counter],
});

export const restLayer = DiscordRest.layer({ token: config.token });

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
