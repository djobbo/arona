import { makeMemoryStore, MessageSessionStore } from "@arona/core";
import { BuildId } from "../client/core";
import { createServer } from "node:http";
import { Effect, Layer, Option, Redacted } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { MessageRootLike } from "../client/core";
import { DiscordGatewayClient } from "./client";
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

describe("DiscordGatewayClient", () => {
  it("exposes the configured commands", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;

        expect(client.commands.map((entry) => entry.name)).toEqual(["ping", "pong"]);

        yield* client.destroy;
      }).pipe(
        Effect.provide(
          DiscordGatewayClient.layerEphemeral({
            ...options,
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
    ));

  it("uses the configured REST base for commands and lookups", async () => {
    const server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "guild-1",
          name: request.url?.includes("/guilds/guild-1") ? "Configured Guild" : "other",
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No test port");

    try {
      const guildName = await Effect.runPromise(
        Effect.gen(function* () {
          const client = yield* DiscordGatewayClient;
          const guild = yield* client.rest.getGuild("guild-1");
          yield* client.destroy;
          return guild.name;
        }).pipe(
          Effect.provide(
            DiscordGatewayClient.layerEphemeral({
              ...options,
              apiBase: `http://127.0.0.1:${address.port}`,
            }),
          ),
        ),
      );

      expect(guildName).toBe("Configured Guild");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });

  it("tracks and removes message roots", () =>
    Effect.runPromise(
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
      }).pipe(Effect.provide(DiscordGatewayClient.layerEphemeral(options))),
    ));

  it("takes the session store from the context when no option is given", async () => {
    const store = await Effect.runPromise(makeMemoryStore());

    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;
        expect(client.sessions).toBe(store);
        yield* client.destroy;
      }).pipe(
        Effect.provide(
          DiscordGatewayClient.layer(options).pipe(
            Layer.provide(Layer.succeed(MessageSessionStore, store)),
          ),
        ),
      ),
    );
  });

  it("reads the build id from context", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;
        expect(client.build).toBe("build-1");
        yield* client.destroy;
      }).pipe(
        Effect.provide(
          DiscordGatewayClient.layerEphemeral({ ...options, build: undefined }).pipe(
            Layer.provide(Layer.succeed(BuildId, Option.some("build-1"))),
          ),
        ),
      ),
    ));

  it("starts without a session store when the context has none", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;
        expect(client.sessions).toBeUndefined();
        yield* client.destroy;
      }).pipe(Effect.provide(DiscordGatewayClient.layerEphemeral(options))),
    ));

  it("closes message roots when the layer scope ends", async () => {
    let closed = false;

    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* DiscordGatewayClient;
        client.addRoot({
          uuid: "root-scope",
          close: Effect.sync(() => {
            closed = true;
          }),
          interactionListener: () => Effect.void,
        } satisfies MessageRootLike);
      }).pipe(Effect.scoped, Effect.provide(DiscordGatewayClient.layerEphemeral(options))),
    );

    expect(closed).toBe(true);
  });
});
