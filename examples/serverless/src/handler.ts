import { layerFileNode } from "@arona/core/node";
import { createInteractionsHandler } from "@arona/platform-discord";
import { DiscordRest } from "@arona/platform-discord";
import { DiscordWorkerClient } from "@arona/platform-discord/worker";
import { Config, Context, Effect, Layer } from "effect";
import { counter } from "./counter.ts";

class HandlerConfig extends Context.Service<HandlerConfig, { readonly publicKey: string }>()(
  "@arona-ex/serverless/HandlerConfig",
) {}

/** Builds the client and REST layers from configuration when the runtime starts. */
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
    }).pipe(Layer.provide(layerFileNode(config.sessionDir)));

    return Layer.merge(clientLayer, DiscordRest.layerFetch({ token: config.token })).pipe(
      Layer.provideMerge(Layer.succeed(HandlerConfig, { publicKey: config.publicKey })),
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
    const client = yield* DiscordWorkerClient;
    const config = yield* HandlerConfig;
    return yield* createInteractionsHandler({
      client,
      publicKey: config.publicKey,
    })(request);
  });
