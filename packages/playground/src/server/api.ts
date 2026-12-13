import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { EngineShape } from "../engine";
import { PlaygroundErrorCode, playgroundError, type PlaygroundError } from "../errors";
import {
  InteractRequestSchema,
  ReplayRequestSchema,
  RenderRequestSchema,
  StateRequestSchema,
} from "../protocol";

const statusFor = (code: string | undefined): number => {
  switch (code) {
    case PlaygroundErrorCode.scenario:
    case PlaygroundErrorCode.notRendered:
      return 404;
    case PlaygroundErrorCode.request:
    case PlaygroundErrorCode.props:
    case PlaygroundErrorCode.control:
    case PlaygroundErrorCode.duplicateScenario:
    case PlaygroundErrorCode.entry:
      return 400;
    default:
      return 500;
  }
};

const problem = (error: PlaygroundError): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(
    {
      error: {
        code: error.code ?? PlaygroundErrorCode.request,
        message: error.message,
        ...(error.repair === undefined ? {} : { repair: error.repair }),
      },
    },
    { status: statusFor(error.code) },
  );

const handle = <A, R>(
  effect: Effect.Effect<A, PlaygroundError, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  effect.pipe(
    Effect.map((value) => HttpServerResponse.jsonUnsafe(value)),
    Effect.catchTag("PlaygroundError", (error) => Effect.succeed(problem(error))),
  );

const invalidBody = (operation: string, cause: unknown): PlaygroundError =>
  playgroundError(operation, "The request body is not valid JSON for this route", cause, {
    code: PlaygroundErrorCode.request,
    repair: "Send the JSON shape documented in the playground README.",
  });

const body = <A>(
  schema: Schema.ConstraintDecoder<A, never>,
  operation: string,
): Effect.Effect<A, PlaygroundError, HttpServerRequest.HttpServerRequest> =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.mapError((cause) => invalidBody(operation, cause)),
  );

/**
 * The playground's JSON API.
 *
 * It is mounted under `/api` by the Vite plugin and exercises the same engine
 * the programmatic API uses, so a browser session and a script see identical
 * renders and logs.
 */
export const apiRoutes = (engine: EngineShape) =>
  HttpRouter.addAll([
    HttpRouter.route(
      "GET",
      "/api/info",
      handle(
        Effect.succeed({
          title: engine.title,
          scenarios: engine.scenarios,
        }),
      ),
    ),
    HttpRouter.route("POST", "/api/render", () =>
      handle(body(RenderRequestSchema, "render").pipe(Effect.flatMap(engine.render))),
    ),
    HttpRouter.route("POST", "/api/interact", () =>
      handle(body(InteractRequestSchema, "interact").pipe(Effect.flatMap(engine.interact))),
    ),
    HttpRouter.route("POST", "/api/replay", () =>
      handle(body(ReplayRequestSchema, "replay").pipe(Effect.flatMap(engine.replay))),
    ),
    HttpRouter.route("GET", "/api/state", () =>
      handle(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const url = new URL(request.url, "http://playground.local");
          const scenario = url.searchParams.get("scenario");
          const platform = url.searchParams.get("platform");
          if (scenario === null) {
            return yield* playgroundError(
              "state",
              "The state request needs a scenario",
              new Error("Missing scenario"),
              {
                code: PlaygroundErrorCode.request,
                repair: "Pass ?scenario=<id> and an optional ?platform=discord|slack.",
              },
            );
          }
          const decoded = yield* Schema.decodeUnknownEffect(StateRequestSchema)({
            scenario,
            ...(platform === null ? {} : { platform }),
          }).pipe(Effect.mapError((cause) => invalidBody("state", cause)));
          return yield* engine.state(decoded);
        }),
      ),
    ),
  ]);
