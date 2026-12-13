import { generateKeyPairSync, sign } from "node:crypto";
import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe, expect, it } from "@effect/vitest";
import {
  type InteractionsClientShape,
  InteractionsClient,
  makeDiscordClient,
  type RegisteredCommand,
} from "../client/core";
import { DiscordRest } from "../rest";
import { createInteractionsHandler, Interactions } from "./index";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicDer = publicKey.export({ format: "der", type: "spki" });
const publicHex = (Buffer.isBuffer(publicDer) ? publicDer : Buffer.from(publicDer))
  .subarray(-32)
  .toString("hex");

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const fakeHttp = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(JSON.stringify({ id: "message", channel_id: "channel" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ),
  ),
);

const restLayer = DiscordRest.layer({
  token: Redacted.make("token"),
  apiBase: "http://discord.test",
}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttp)));

const requestOf = (body: string, timestamp = nowSeconds()): Request => {
  const signature = sign(null, Buffer.from(`${timestamp}${body}`), privateKey).toString("hex");
  return new Request("https://example.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": signature,
      "x-signature-timestamp": String(timestamp),
    },
    body,
  });
};

const pingBody = JSON.stringify({ id: "1", application_id: "app", type: 1, token: "t" });
const commandBody = JSON.stringify({
  id: "2",
  application_id: "app",
  type: 2,
  token: "t",
  data: { name: "block" },
});
const quickBody = JSON.stringify({
  id: "3",
  application_id: "app",
  type: 2,
  token: "t",
  data: { name: "quick" },
});

const runHandler =
  (handler: (request: Request) => Effect.Effect<Response, never, DiscordRest>) =>
  (request: Request) =>
    handler(request).pipe(Effect.provide(restLayer));

describe("Discord interaction replay protection", () => {
  it.effect("rejects a signed request older than the freshness window", () =>
    Effect.gen(function* () {
      const client = makeDiscordClient();
      const handler = runHandler(createInteractionsHandler({ client, publicKey: publicHex }));

      const stale = yield* handler(requestOf(pingBody, nowSeconds() - 3_600));
      expect(stale.status).toBe(401);

      const fresh = yield* handler(requestOf(pingBody));
      expect(fresh.status).toBe(200);

      yield* client.closeRoots;
    }),
  );

  it.effect("allows a runtime to opt out when an upstream enforces replay protection", () =>
    Effect.gen(function* () {
      const client = makeDiscordClient();
      const handler = runHandler(
        createInteractionsHandler({
          client,
          publicKey: publicHex,
          maxSignatureAgeMs: false,
        }),
      );

      const stale = yield* handler(requestOf(pingBody, nowSeconds() - 3_600));
      expect(stale.status).toBe(200);

      yield* client.closeRoots;
    }),
  );

  it.live("times out a request body that never finishes", () =>
    Effect.gen(function* () {
      const client = makeDiscordClient();
      const handler = runHandler(
        createInteractionsHandler({
          client,
          publicKey: publicHex,
          verify: () => Effect.succeed(true),
          bodyTimeout: 20,
        }),
      );

      const body = new ReadableStream<Uint8Array>({ start() {} });
      const request = new Request("https://example.test/interactions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature-timestamp": String(nowSeconds()),
          "x-signature-ed25519": "00",
        },
        body,
        duplex: "half",
      } as RequestInit);

      const response = yield* handler(request);
      expect(response.status).toBe(408);

      yield* client.closeRoots;
    }),
  );
});

describe("Interactions layer concurrency", () => {
  it.effect("does not let one slow request block a second interaction", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      let quickHandled = false;
      const block: RegisteredCommand = {
        name: "block",
        handler: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.asVoid,
          ),
      };
      const quick: RegisteredCommand = {
        name: "quick",
        handler: () =>
          Effect.sync(() => {
            quickHandled = true;
          }),
      };
      const client: InteractionsClientShape = makeDiscordClient({ commands: [block, quick] });

      const layer = Interactions.layer({
        publicKey: publicHex,
        verify: () => Effect.succeed(true),
        firstFrameTimeout: false,
      }).pipe(Layer.provide(Layer.merge(Layer.succeed(InteractionsClient, client), restLayer)));

      yield* Effect.gen(function* () {
        const interactions = yield* Interactions;
        const blocked = yield* Effect.forkChild(interactions.handle(requestOf(commandBody)));
        // The first request is now inside its handler and holds a permit in a
        // serialized implementation.
        yield* Deferred.await(started);

        // The admission gate is a bound, not a lock: another interaction runs
        // while the slow one is still in flight.
        const pong = yield* interactions
          .handle(requestOf(pingBody))
          .pipe(Effect.timeout("1 second"));
        expect(pong.status).toBe(200);

        const second = yield* interactions
          .handle(requestOf(quickBody))
          .pipe(Effect.timeout("1 second"));
        expect(second.status).toBe(200);
        expect(quickHandled).toBe(true);

        yield* Fiber.interrupt(blocked);
        yield* Deferred.succeed(gate, undefined);
      }).pipe(Effect.provide(layer));
    }),
  );
});
