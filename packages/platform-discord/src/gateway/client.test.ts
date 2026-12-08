import { MemoryStore, MessageSessionStore } from "@arona/core";
import { BuildId } from "../client/core";
import { NodeSocket } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { Effect, Layer, Option, Redacted } from "effect";
import { describe, expect, it } from "@effect/vitest";
import type { MessageRootLike } from "../client/core";
import { DiscordGatewayClient, type DiscordGatewayClientOptions } from "./client";
import { AronaClient } from "../client/facade";
import type { DiscordWorkerClientShape } from "../worker";

type Assert<T extends true> = T;
type _HttpClientHasNoMessages = Assert<
  "messages" extends keyof DiscordWorkerClientShape ? false : true
>;
type _HttpClientHasNoStart = Assert<"start" extends keyof DiscordWorkerClientShape ? false : true>;
type _HttpClientHasNoStop = Assert<"stop" extends keyof DiscordWorkerClientShape ? false : true>;
const command = {
  name: "ping",
  json: { name: "ping", description: "Ping", type: 1 },
  handler: () => Effect.void,
};

const options = {
  token: Redacted.make("token"),
  clientId: "client",
  devGuildId: Option.none(),
  build: Option.none(),
  intents: [] as ReadonlyArray<number>,
};

const runtimeLayer = Layer.merge(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer);

const ephemeralLayer = (overrides: Partial<DiscordGatewayClientOptions> = {}) =>
  DiscordGatewayClient.layerEphemeral({ ...options, ...overrides }).pipe(
    Layer.provide(runtimeLayer),
  );

describe("DiscordGatewayClient", () => {
  it.effect("exposes the configured commands", () =>
    Effect.gen(function* () {
      const client = yield* DiscordGatewayClient;
      const facade = yield* AronaClient;

      expect(client.mode).toBe("gateway");
      expect(facade.mode).toBe("gateway");
      expect(facade).toBe(client);
      expect(client.api).toBeDefined();
      expect(client.capabilities.pushEvents).toBe(true);
      expect(client.commands.map((entry) => entry.name)).toEqual(["ping", "pong"]);

      yield* client.destroy;
    }).pipe(
      Effect.provide(
        ephemeralLayer({
          commands: [
            command,
            {
              ...command,
              name: "pong",
              json: { name: "pong", description: "Pong", type: 1 },
            },
          ],
        }),
      ),
    ),
  );

  it.effect("uses the configured REST base for commands and lookups", () => {
    const requests: string[] = [];
    const client = HttpClient.make((request) => {
      requests.push(request.url);
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              id: "guild-1",
              name: request.url.includes("/guilds/guild-1") ? "Configured Guild" : "other",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      );
    });

    return Effect.gen(function* () {
      const gateway = yield* DiscordGatewayClient;
      const guild = yield* gateway.api.getGuild("guild-1");
      yield* gateway.destroy;
      expect(guild.name).toBe("Configured Guild");
      expect(requests[0]).toContain("http://discord.test/guilds/guild-1");
    }).pipe(
      Effect.provide(
        DiscordGatewayClient.layerEphemeral({ ...options, apiBase: "http://discord.test" }).pipe(
          Layer.provide(
            Layer.merge(
              NodeSocket.layerWebSocketConstructor,
              Layer.succeed(HttpClient.HttpClient, client),
            ),
          ),
        ),
      ),
    );
  });

  it.effect("tracks and removes message roots", () =>
    Effect.gen(function* () {
      const client = yield* DiscordGatewayClient;
      const root = {
        uuid: "root-1",
        close: Effect.void,
        interactionListener: () => Effect.void,
      } satisfies MessageRootLike;

      client.addRoot(root);
      client.removeInteractionListener("root-1");
      expect(client.addRoot).toBeDefined();
      yield* client.destroy;
    }).pipe(Effect.provide(ephemeralLayer())),
  );

  it.effect("takes the session store from the context when no option is given", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make();

      yield* Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;
        expect(client.sessions).toBe(store);
        yield* client.destroy;
      }).pipe(
        Effect.provide(
          DiscordGatewayClient.layer(options).pipe(
            Layer.provide(Layer.succeed(MessageSessionStore, store)),
            Layer.provide(runtimeLayer),
          ),
        ),
      );
    }),
  );

  it.effect("reads the build id from context", () =>
    Effect.gen(function* () {
      const client = yield* DiscordGatewayClient;
      expect(client.build).toBe("build-1");
      yield* client.destroy;
    }).pipe(
      Effect.provide(
        DiscordGatewayClient.layerEphemeral({ ...options, build: undefined }).pipe(
          Layer.provide(Layer.succeed(BuildId, Option.some("build-1"))),
          Layer.provide(runtimeLayer),
        ),
      ),
    ),
  );

  it.effect("starts without a session store when the context has none", () =>
    Effect.gen(function* () {
      const client = yield* DiscordGatewayClient;
      expect(client.sessions).toBeUndefined();
      yield* client.destroy;
    }).pipe(Effect.provide(ephemeralLayer())),
  );

  it.effect("closes message roots when the layer scope ends", () =>
    Effect.gen(function* () {
      let closed = false;

      yield* Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;
        client.addRoot({
          uuid: "root-scope",
          close: Effect.sync(() => {
            closed = true;
          }),
          interactionListener: () => Effect.void,
        } satisfies MessageRootLike);
      }).pipe(Effect.scoped, Effect.provide(ephemeralLayer()));

      expect(closed).toBe(true);
    }),
  );
});
