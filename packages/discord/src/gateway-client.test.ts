import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { DiscordGatewayClient, type DiscordMessageRootLike } from "./gateway-client";

const command = {
  name: "ping",
  json: { name: "ping", description: "Ping", type: 1 },
  handler: () => Effect.void,
};

describe("DiscordGatewayClient", () => {
  it("registers, lists, and removes commands", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new DiscordGatewayClient({
          token: "token",
          clientId: "client",
          intents: [],
        });

        client.addCommands([command]);
        expect(client.commands.map((entry) => entry.name)).toEqual(["ping"]);
        client.addCommand({
          ...command,
          name: "pong",
          json: { name: "pong", description: "Pong", type: 1 },
        });
        expect(client.commands.map((entry) => entry.name)).toEqual(["ping", "pong"]);
        client.removeCommand("ping");
        expect(client.commands.map((entry) => entry.name)).toEqual(["pong"]);

        yield* client.destroy();
      }),
    ));

  it("tracks and removes message roots", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = new DiscordGatewayClient({
          token: "token",
          clientId: "client",
          intents: [],
        });
        const root = {
          uuid: "root-1",
          close: Effect.void,
          interactionListener: () => Effect.void,
        } satisfies DiscordMessageRootLike;

        client.addRoot(root);
        expect(client.removeInteractionListener("root-1")).toBe(client);
        yield* client.destroy();
      }),
    ));
});
