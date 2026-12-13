import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer, type Scope } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { createServer } from "node:http";
import { cliError, type CliError } from "../../errors";

export interface PreviewServer {
  readonly url: string;
}

/** Serves the inert preview page and its snapshot on loopback only. */
export const withPreviewServer = Effect.fnUntraced(function* (
  port: number,
  html: string,
  snapshot: unknown,
  run: (server: PreviewServer) => Effect.Effect<void, CliError>,
): Effect.fn.Return<void, CliError, Scope.Scope> {
  const routes = HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add("GET", "/", Effect.succeed(HttpServerResponse.html(html)));
      yield* router.add(
        "GET",
        "/snapshot.json",
        Effect.succeed(HttpServerResponse.jsonUnsafe(snapshot)),
      );
      yield* router.add("GET", "/health", Effect.succeed(HttpServerResponse.text("ok")));
    }),
  );

  yield* Layer.build(
    HttpRouter.serve(routes).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { port, host: "127.0.0.1" })),
    ),
  ).pipe(
    Effect.mapError((cause) =>
      cliError(
        `The preview server could not listen on port ${port}`,
        cause,
        `Stop the process using port ${port}, or run \`arona preview --port <free-port>\`.`,
      ),
    ),
  );

  yield* run({ url: `http://127.0.0.1:${port}` });
});
