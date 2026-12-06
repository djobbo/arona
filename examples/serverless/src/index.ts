// traits-ignore-file effect-native-apis-only: node:http is an async callback API; this example adapter is the boundary that lifts it into Effect.
import { createServer } from "node:http";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, ManagedRuntime } from "effect";
import { handle, layer } from "./handler.ts";

const readBody = async (request: import("node:http").IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

const appendHeader = (
  headers: Headers,
  name: string,
  value: string | string[] | undefined,
): void => {
  if (Array.isArray(value)) {
    for (const one of value) headers.append(name, one);
    return;
  }
  if (value !== undefined) headers.set(name, value);
};

const headersOf = (request: import("node:http").IncomingMessage): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) appendHeader(headers, name, value);
  return headers;
};

const requestUrl = (request: import("node:http").IncomingMessage, port: number): string =>
  `http://${request.headers.host ?? `localhost:${port}`}${request.url ?? "/"}`;

const toFetchRequest = async (
  request: import("node:http").IncomingMessage,
  port: number,
): Promise<Request> => {
  const method = request.method ?? "POST";
  const bodyless = method === "GET" || method === "HEAD";
  return new Request(requestUrl(request, port), {
    method,
    headers: headersOf(request),
    ...(bodyless ? {} : { body: new Uint8Array(await readBody(request)) }),
  });
};

const program = Effect.gen(function* () {
  const port = yield* Config.Number("PORT").pipe(Config.withDefault(3000));
  const runtime = yield* Effect.acquireRelease(
    Effect.sync(() => ManagedRuntime.make(layer)),
    (managed) => managed.disposeEffect,
  );

  const server = createServer((request, response) => {
    const run = async () => {
      const fetched = await toFetchRequest(request, port);
      const result = await runtime.runPromise(handle(fetched));
      response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
      response.end(Buffer.from(await result.arrayBuffer()));
    };
    void run();
  });

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      server.listen(port, () => {
        console.log(`HTTP interaction endpoint listening on http://localhost:${port}/interactions`);
      }),
    ),
    (server) =>
      Effect.sync(() => {
        server.close();
      }),
  );
  yield* Effect.log("Point Discord's Interactions Endpoint URL at the public URL for this route.");
  return yield* Effect.never;
});

NodeRuntime.runMain(Effect.scoped(program));
