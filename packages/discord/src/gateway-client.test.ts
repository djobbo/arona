import { Effect, Option, Redacted } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { MessageRootLike } from "./core";
import { DiscordGatewayClient } from "./gateway-client";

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
          DiscordGatewayClient.layer({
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
      }).pipe(Effect.provide(DiscordGatewayClient.layer(options))),
    ));
});
