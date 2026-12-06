import http from "http";
import { Effect, type Scope } from "effect";
import { attempt, type CliError } from "../../errors";

export interface PreviewServer {
  readonly url: string;
  close(): Promise<void>;
}

/** Serves the inert preview page and its snapshot on loopback only. */
export const startPreviewServer = (
  port: number,
  html: string,
  snapshot: unknown,
): Effect.Effect<PreviewServer, CliError> => {
  const json = JSON.stringify(snapshot, null, 2);

  return attempt(
    `The preview server could not listen on port ${port}`,
    () =>
      new Promise<PreviewServer>((resolve, reject) => {
        const server = http.createServer((request, response) => {
          if (request.url === "/snapshot.json") {
            response.writeHead(200, {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
            });
            response.end(json);
            return;
          }
          if (request.url === "/health") {
            response.writeHead(200, { "content-type": "text/plain" });
            response.end("ok");
            return;
          }
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end(html);
        });

        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          const address = server.address();
          if (address === null || typeof address === "string") {
            server.close();
            reject(new Error("The preview server did not report a port"));
            return;
          }
          resolve({
            url: `http://127.0.0.1:${address.port}`,
            close: () =>
              new Promise<void>((done) => {
                server.close(() => done());
              }),
          });
        });
      }),
    `Stop the process using port ${port}, or run \`arona preview --port <free-port>\`.`,
  );
};

/** Starts the server and closes it when the surrounding scope ends. */
export const withPreviewServer = (
  port: number,
  html: string,
  snapshot: unknown,
  run: (server: PreviewServer) => Effect.Effect<void, CliError>,
): Effect.Effect<void, CliError, Scope.Scope> =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      startPreviewServer(port, html, snapshot),
      (current) => Effect.promise(() => current.close()).pipe(Effect.ignore),
    );
    yield* run(server);
  });
