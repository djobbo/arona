import type { SessionStoreError } from "@arona/core";
import { Effect, Exit, Schema, type Scope } from "effect";
import { createServer, type Server } from "node:http";

/** A health server could not bind or close its port. */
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
 * Runs one liveness probe and maps the result to an HTTP status.
 *
 * The readiness endpoint checks the database, not just the event loop, so a
 * load balancer removes an instance whose Postgres connection is gone.
 */
export const probe = (
  service: string,
  check: Effect.Effect<void, SessionStoreError>,
): Promise<HealthReport> =>
  Effect.runPromiseExit(check).then((exit) =>
    Exit.isSuccess(exit)
      ? { status: 200, body: { status: "ok", service } }
      : { status: 503, body: { status: "unavailable", service } },
  );

/**
 * Starts a health server for the lifetime of the scope.
 *
 * `GET /healthz` answers as soon as the process is alive. `/readyz` runs the
 * supplied check - pass `Postgres.ping(client)` - and answers 503 when it
 * fails. Both close with the scope, so SIGTERM drains in-flight requests and
 * then releases the port.
 */
export const start = (options: {
  readonly port: number;
  readonly host?: string | undefined;
  readonly service: string;
  readonly check: Effect.Effect<void, SessionStoreError>;
}): Effect.Effect<Server, HealthServerError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<Server>((resolve, reject) => {
          const server = createServer((request, response) => {
            const path = (request.url ?? "/").split("?")[0];
            const send = (report: HealthReport) => {
              response.statusCode = report.status;
              response.setHeader("content-type", "application/json");
              response.end(JSON.stringify(report.body));
            };
            if (path === "/healthz") {
              send({ status: 200, body: { status: "ok", service: options.service } });
              return;
            }
            if (path === "/readyz") {
              void probe(options.service, options.check).then(send);
              return;
            }
            response.statusCode = 404;
            response.end();
          });
          server.once("error", reject);
          server.listen(options.port, options.host, () => {
            server.off("error", reject);
            resolve(server);
          });
        }),
      catch: (cause) =>
        new HealthServerError({ message: "Could not start the health server", cause }),
    }),
    (server) =>
      Effect.tryPromise({
        try: () =>
          new Promise<void>((resolve, reject) => {
            // `close` stops accepting and waits for in-flight requests; idle
            // keep-alive sockets are closed by Node so shutdown stays bounded.
            server.close((error) => (error === undefined ? resolve() : reject(error)));
          }),
        catch: (cause) =>
          new HealthServerError({ message: "Could not stop the health server", cause }),
      }).pipe(Effect.orDie),
  );
