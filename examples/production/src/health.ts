import type { SessionStoreError } from "@arona/core";
import { Effect, Exit, Layer, Schema } from "effect";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { NodeHttpServer } from "@effect/platform-node";
import { createServer } from "node:http";

/** The health server could not bind or release its port. */
export class HealthServerError extends Schema.TaggedError<
  HealthServerError,
  { readonly brand: unique symbol }
>()("HealthServerError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface HealthReport {
  readonly status: number;
  readonly body: {
    readonly status: "ok" | "unavailable";
    readonly service: string;
  };
}

/**
 * Runs one readiness probe and maps the result to an HTTP status.
 *
 * `/readyz` checks the database, not just the event loop, so a load balancer
 * removes an instance whose PostgreSQL connection is gone.
 */
export const probe = (
  service: string,
  check: Effect.Effect<void, SessionStoreError>,
): Effect.Effect<HealthReport> =>
  Effect.exit(check).pipe(
    Effect.map((exit) =>
      Exit.isSuccess(exit)
        ? { status: 200, body: { status: "ok" as const, service } }
        : { status: 503, body: { status: "unavailable" as const, service } },
    ),
  );

const respond = (report: HealthReport): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(report.body).pipe(HttpServerResponse.setStatus(report.status));

const handler = (
  options: HealthOptions,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const path = request.url.split("?")[0];
    if (path === "/healthz") {
      return respond({ status: 200, body: { status: "ok", service: options.service } });
    }
    if (path === "/readyz") {
      return respond(yield* probe(options.service, options.check));
    }
    return HttpServerResponse.empty({ status: 404 });
  });

export interface HealthOptions {
  readonly port: number;
  readonly host?: string | undefined;
  readonly service: string;
  /** Pass `Postgres.ping(client)`: one round-trip readiness probe. */
  readonly check: Effect.Effect<void, SessionStoreError>;
}

/**
 * Serves the health endpoints on an `HttpServer` owned by the caller.
 *
 * Use this when the process already runs Effect HTTP for another route.
 */
export const serve = (options: HealthOptions): Layer.Layer<never, never, HttpServer.HttpServer> =>
  HttpServer.serve(handler(options));

/**
 * Starts a health server for the lifetime of the layer scope.
 *
 * `GET /healthz` answers as soon as the process is alive. `/readyz` runs the
 * supplied check and answers 503 when it fails. Build the layer inside the
 * shutdown scope: a bind failure fails startup, and SIGTERM stops accepting
 * connections, drains in-flight requests and releases the port.
 */
export const layer = (options: HealthOptions): Layer.Layer<never, HealthServerError> =>
  serve(options).pipe(
    Layer.provide(
      NodeHttpServer.layer(createServer, {
        port: options.port,
        ...(options.host === undefined ? {} : { host: options.host }),
      }),
    ),
    Layer.catchCause((cause) =>
      Layer.effectDiscard(
        Effect.fail(new HealthServerError({ message: "Could not start the health server", cause })),
      ),
    ),
  );
