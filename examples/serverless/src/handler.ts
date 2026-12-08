import { FileStore } from "@arona/core/node";
import { Interactions, bot, layerHttp, transport } from "@arona/platform-discord";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Config, Effect, Layer } from "effect";
import { counter } from "./counter.ts";

const serverlessBot = bot({
  name: "serverless",
  commands: [counter],
});

/** Builds the client, REST, and interactions layers from configuration. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* Config.all({
      token: Config.Redacted("DISCORD_APP_TOKEN"),
      publicKey: Config.NonEmptyString("DISCORD_PUBLIC_KEY"),
      sessionDir: Config.String("ARONA_SESSION_DIR").pipe(Config.withDefault("./.arona/sessions")),
      build: Config.option(Config.String("BUILD_ID")),
    });

    const clientLayer = layerHttp(serverlessBot, transport.http({ token: config.token }), {
      build: config.build,
    }).pipe(
      Layer.provide(FileStore.layerNode(config.sessionDir)),
      Layer.provide(FetchHttpClient.layer),
    );

    return Interactions.layer({ publicKey: config.publicKey }).pipe(Layer.provide(clientLayer));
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
