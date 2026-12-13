import { SessionStoreError } from "@arona/core";
import { Context, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import { NodeHttpServer } from "@effect/platform-node";
import { createServer } from "node:http";
import { describe, expect, it } from "@effect/vitest";
import { probe, serve } from "./health.ts";

describe("health probe", () => {
  it.effect("reports ok when the store round-trip succeeds", () =>
    Effect.gen(function* () {
      expect(yield* probe("arona-bot", Effect.void)).toEqual({
        status: 200,
        body: { status: "ok", service: "arona-bot" },
      });
    }),
  );

  it.effect("reports unavailable when the store round-trip fails", () =>
    Effect.gen(function* () {
      const failure = Effect.fail(new SessionStoreError({ message: "database is gone" }));
      expect(yield* probe("arona-bot", failure)).toEqual({
        status: 503,
        body: { status: "unavailable", service: "arona-bot" },
      });
    }),
  );

  it.effect("serves liveness and readiness over HTTP", () =>
    Effect.gen(function* () {
      const serverContext = yield* Layer.build(
        NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }),
      );
      const server = Context.get(serverContext, HttpServer.HttpServer);
      const base = NetAddress.formatUrlUnsafe(server.address);

      yield* Layer.build(
        serve({
          port: 0,
          service: "arona-bot",
          check: Effect.void,
        }).pipe(Layer.provide(Layer.succeedContext(serverContext))),
      );

      const client = yield* HttpClient.HttpClient;

      const live = yield* client.get(`${base}/healthz`);
      expect(live.status).toBe(200);
      expect(yield* live.json).toEqual({ status: "ok", service: "arona-bot" });

      const ready = yield* client.get(`${base}/readyz`);
      expect(ready.status).toBe(200);

      const missing = yield* client.get(`${base}/nope`);
      expect(missing.status).toBe(404);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});
