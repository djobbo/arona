import { MemoryStore, MessageRootClient, PushTransport } from "@arona/core";
import {
  DiscordTransport,
  discordTransportCapabilities,
  type DiscordGatewayTransport,
  type DiscordHttpTransport,
} from "./transport";
import { UiSchema } from "effect/ui";
import { Context, Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { AronaClient } from "./client/facade";
import { DiscordGatewayClient } from "./gateway/client";
import { DiscordWorkerClient, worker } from "./worker";
import { DiscordRest } from "./rest";
import { Intent, SlashCommand } from "./public";
import { bot } from "./bot";
import { layerGateway, layerHttp } from "./high-level";
import { Text } from "./components";
import * as Discord from "./vocabulary";

const Ping = Discord.component({
  name: "Ping",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Clicked: {} }),
}).make({
  init: () => ({}),
  update: { Clicked: ($) => $.model },
  view: (h) => Text(h, "pong"),
});

const ping = SlashCommand.make("ping", {
  description: "Ping the bot",
  component: Ping,
});

const pingBot = bot({
  name: "ping",
  commands: [ping],
  intents: [Intent.Guilds, Intent.GuildMessages],
});

const rest = Effect.map(
  Layer.build(DiscordRest.layerFetch({ token: Redacted.make("token") })),
  (context) => Context.get(context, DiscordRest),
);

const gatewayTransport = (api: DiscordRest["Service"]): DiscordGatewayTransport => ({
  mode: "gateway",
  capabilities: discordTransportCapabilities.gateway,
  api,
  events: Stream.empty,
  start: Effect.void,
  ready: Effect.never,
  stop: Effect.void,
});

const httpTransport = (api: DiscordRest["Service"]): DiscordHttpTransport => ({
  mode: "http",
  capabilities: discordTransportCapabilities.http,
  api,
  stop: Effect.void,
});

const gatewayLayer = (api: DiscordRest["Service"]) =>
  Layer.merge(
    Layer.succeed(DiscordTransport, gatewayTransport(api)),
    Layer.succeed(PushTransport<DiscordGatewayTransport>("discord.gateway"), gatewayTransport(api)),
  );

describe("Discord bot spec", () => {
  it("exposes a pure manifest", () => {
    expect(pingBot.manifest).toMatchObject({
      name: "ping",
      platform: "discord",
      intents: Intent.Guilds | Intent.GuildMessages,
      commands: [{ name: "ping", description: "Ping the bot", type: 1 }],
    });
    expect(pingBot.manifest.capabilities.gateway.pushEvents).toBe(true);
    expect(pingBot.manifest.capabilities.http.pushEvents).toBe(false);
  });
});

describe("Discord transport injection", () => {
  it.effect("builds a gateway client from a PushTransport", () =>
    Effect.gen(function* () {
      const api = yield* rest;
      const context = yield* Layer.build(
        DiscordGatewayClient.layerFromTransportEphemeral({
          clientId: "client",
          commands: [ping],
        }).pipe(
          Layer.provide(
            Layer.succeed(
              PushTransport<DiscordGatewayTransport>("discord.gateway"),
              gatewayTransport(api),
            ),
          ),
        ),
      );
      const client = Context.get(context, DiscordGatewayClient);
      const facade = Context.get(context, AronaClient);

      expect(client.mode).toBe("gateway");
      expect(client.commands.map((command) => command.name)).toEqual(["ping"]);
      expect(facade.mode).toBe("gateway");
      yield* client.destroy;
    }),
  );

  it.effect("builds a Worker client and provides DiscordRest", () =>
    Effect.gen(function* () {
      const api = yield* rest;
      const context = yield* Layer.build(
        DiscordWorkerClient.layerFromTransportEphemeral().pipe(
          Layer.provide(Layer.succeed(DiscordTransport, httpTransport(api))),
        ),
      );
      const client = Context.get(context, DiscordWorkerClient);
      const facade = Context.get(context, AronaClient);

      expect(client.mode).toBe("http");
      expect(facade.mode).toBe("http");
      expect(Context.get(context, DiscordRest)).toBe(api);
      yield* client.destroy;
    }),
  );

  it.effect("narrows the layer output from the transport mode", () =>
    Effect.gen(function* () {
      const api = yield* rest;
      const gateway = layerGateway(
        pingBot,
        {
          mode: "gateway",
          layer: gatewayLayer(api),
        },
        { clientId: "client" },
      ).pipe(Layer.provide(MemoryStore.layer()));
      const http = layerHttp(pingBot, {
        mode: "http",
        layer: Layer.succeed(DiscordTransport, httpTransport(api)),
      }).pipe(Layer.provide(MemoryStore.layer()));

      const gatewayContext = yield* Layer.build(gateway);
      const httpContext = yield* Layer.build(http);

      expect(Context.get(gatewayContext, AronaClient).mode).toBe("gateway");
      expect(Context.get(httpContext, AronaClient).mode).toBe("http");
      expect(Context.get(httpContext, MessageRootClient)).toBeDefined();
      expect(Option.isNone(Context.get(gatewayContext, DiscordGatewayClient).user)).toBe(true);
    }),
  );

  it.effect("builds a Worker callback pair", () =>
    Effect.gen(function* () {
      const api = yield* rest;
      const pair = worker(pingBot, {
        transport: {
          mode: "http",
          layer: Layer.succeed(DiscordTransport, httpTransport(api)),
        },
        store: MemoryStore.layer(),
        runtime: Layer.empty,
        publicKey: "00",
        clientId: "client",
      });

      const context = yield* Layer.build(pair.layer);
      expect(Context.get(context, AronaClient).mode).toBe("http");
    }),
  );
});
