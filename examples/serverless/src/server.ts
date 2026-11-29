import { createServer } from "node:http";
import { DiscordRest } from "@arona/discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, ManagedRuntime } from "effect";
import { handler, token } from "./app.ts";

const program = Effect.gen(function* () {
  const port = yield* Config.Number("PORT").pipe(Config.withDefault(3000));
  const runtime = ManagedRuntime.make(DiscordRest.layer({ token }));

  const server = createServer((request, response) => {
    const handle = async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));

      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (Array.isArray(value)) {
          for (const one of value) headers.append(name, one);
        } else if (value !== undefined) {
          headers.set(name, value);
        }
      }

      const url = `http://${request.headers.host ?? `localhost:${port}`}${request.url ?? "/"}`;
      const body = Buffer.concat(chunks);
      const fetched = new Request(url, {
        method: request.method ?? "POST",
        headers,
        ...(request.method === "GET" || request.method === "HEAD"
          ? {}
          : { body: new Uint8Array(body) }),
      });

      const result = await runtime.runPromise(handler(fetched));
      response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
      response.end(Buffer.from(await result.arrayBuffer()));
    };
    void handle();
  });

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      server.listen(port, () => {
        console.log(
          `HTTP interaction endpoint listening on http://localhost:${port}/interactions`,
        );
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
