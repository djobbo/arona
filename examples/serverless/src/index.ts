import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { handle, layer } from "./handler.ts";

const program = Effect.gen(function* () {
  const port = yield* Config.Number("PORT").pipe(Config.withDefault(3000));

  const server = HttpServer.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const web = yield* Effect.fromResult(HttpServerRequest.toWebResult(request));
      return HttpServerResponse.fromWeb(yield* handle(web));
    }),
  ).pipe(Layer.provide(NodeHttpServer.layer(createServer, { port })), Layer.provide(layer));

  yield* Effect.log(
    `Point Discord's Interactions Endpoint URL at the public URL for http://localhost:${port}/interactions`,
  );
  return yield* Layer.launch(server);
});

NodeRuntime.runMain(program);
