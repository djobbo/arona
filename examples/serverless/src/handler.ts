import { FileStore } from "@arona/core/node";
import { DiscordRest, Interactions } from "@arona/platform-discord";
import { DiscordWorkerClient } from "@arona/platform-discord/worker";
import { Config, Effect, Layer } from "effect";
import { counter } from "./counter.ts";

/** Builds the client, REST, and interactions layers from configuration. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* Config.all({
      token: Config.Redacted("DISCORD_APP_TOKEN"),
      publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
      sessionDir: Config.String("ARONA_SESSION_DIR").pipe(Config.withDefault("./.arona/sessions")),
      build: Config.option(Config.String("BUILD_ID")),
    });

    const clientLayer = DiscordWorkerClient.layer({
      build: config.build,
      commands: [counter],
    }).pipe(Layer.provide(FileStore.layerNode(config.sessionDir)));

    return Interactions.layer({ publicKey: config.publicKey }).pipe(
      Layer.provide(Layer.merge(clientLayer, DiscordRest.layerFetch({ token: config.token }))),
    );
  }),
);

/**
 * The Effect handler to export from a Vercel/Cloudflare/Node route.
 *
 * Inline mode keeps modals working. Set `defer: true` and a `background` hook
 * when the work may exceed Discord's three-second acknowledgement deadline.
 */
export const handle = (request: Request) =>
  Effect.gen(function* () {
    const interactions = yield* Interactions;
    return yield* interactions.handle(request);
  });
