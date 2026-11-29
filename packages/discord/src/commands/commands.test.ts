import { layerMemory, MessageSessionStore } from "@arona/core";
import { UiSchema } from "@effect/ui";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { ActionRow, Button, Container, Text } from "../components";
import { DiscordGatewayClient } from "../gateway-client";
import { RestOptions } from "../http";
import {
  asChatInputCommandInteraction,
  asDiscordInteraction,
  FakeChannel,
  findButtonCustomId,
  findComponent,
} from "../testing";
import * as Discord from "../vocabulary";
import { ApplicationCommandOptionType } from "../model";
import { SlashCommandBuilder, getTypedInteraction } from "./command-builder";
import { SlashCommand } from "./slash-command-api";
import { DiscordRest } from "../rest";
import {
  commandBodies,
  commandRoute,
  commandSummaries,
  fetchGuildName,
} from "./helpers/reload-commands";

describe("getTypedInteraction", () => {
  it("reads typed option values into params", () => {
    const command = new SlashCommandBuilder<unknown>()
      .addTypedStringOption((option) => option.setName("name").setRequired(true))
      .addTypedIntegerOption((option) => option.setName("count"));

    const interaction = {
      options: {
        getString: (name: string) => (name === "name" ? "Ada" : null),
        getInteger: (name: string) => (name === "count" ? 2 : null),
      },
    };

    const typed = getTypedInteraction(command, asChatInputCommandInteraction(interaction));
    expect(typed.params).toEqual({ name: "Ada", count: 2 });
  });
});

describe("reload command helpers", () => {
  const command = new SlashCommandBuilder().setName("ping").setDescription("Ping");

  it("uses guild routes when a dev guild is set", () => {
    expect(commandRoute({ clientId: "client", devGuildId: "guild" })).toBe(
      "/applications/client/guilds/guild/commands",
    );
    expect(commandRoute({ clientId: "client" })).toBe("/applications/client/commands");
  });

  it("maps command wrappers and builders to JSON bodies", () => {
    const bodies = commandBodies([
      command,
      { command: new SlashCommandBuilder().setName("pong").setDescription("Pong") },
    ]);
    const nameOf = (body: unknown): string | undefined => {
      if (typeof body !== "object" || body === null || !("name" in body)) return undefined;
      return typeof body["name"] === "string" ? body["name"] : undefined;
    };
    expect(bodies.map(nameOf)).toEqual(["ping", "pong"]);
  });

  it("summarizes command names and their arguments", () => {
    const search = new SlashCommandBuilder<unknown>()
      .setName("search")
      .setDescription("Search")
      .addTypedStringOption((option) =>
        option.setName("query").setDescription("Query").setRequired(true),
      )
      .addTypedIntegerOption((option) => option.setName("limit").setDescription("Limit"));

    expect(commandSummaries([command, search])).toEqual([
      "ping",
      "search(query:string!, limit:integer)",
    ]);
  });

  it("does not fetch a guild name without a dev guild", async () => {
    await expect(
      Effect.runPromise(fetchGuildName({}).pipe(Effect.provide(DiscordRest.layer({ token: "t" })))),
    ).resolves.toBeUndefined();
  });
});

describe("SlashCommand", () => {
  it("declares registration JSON and parses typed params", () => {
    const SearchView = Discord.component({
      name: "SearchView",
      props: Schema.Struct({ query: Schema.String, limit: Schema.optional(Schema.Finite) }),
      model: Schema.Struct({}),
      message: Schema.Never,
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => Text(h, `Searching ${h.props.query}`),
    });

    const Search = SlashCommand.make("search", {
      description: "Search characters",
      options: {
        query: SlashCommand.string({ description: "Search query", required: true }),
        limit: SlashCommand.integer({ description: "Page size", minValue: 1 }),
      },
      component: SearchView,
    });

    expect(Search.contract.toJSON()).toEqual({
      type: 1,
      name: "search",
      description: "Search characters",
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: "query",
          description: "Search query",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.Integer,
          name: "limit",
          description: "Page size",
          min_value: 1,
        },
      ],
    });

    const options = new RestOptions({
      options: [
        { name: "query", type: ApplicationCommandOptionType.String, value: "Rick" },
        { name: "limit", type: ApplicationCommandOptionType.Integer, value: 5 },
      ],
    });
    const params: { readonly query: string; readonly limit?: number | undefined } =
      Search.contract.parse(options);
    expect(params).toEqual({ query: "Rick", limit: 5 });
  });

  it("renders the component with the command params as props", async () => {
    const CommandView = Discord.component({
      name: "CommandView",
      props: Schema.Struct({ name: Schema.String }),
      model: Schema.Struct({}),
      message: Schema.Never,
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => Text(h, `Hello ${h.props.name}`),
    });

    const command = SlashCommand.make("hello", {
      description: "Say hello",
      options: {
        name: SlashCommand.string({ description: "Who to greet", required: true }),
      },
      component: CommandView,
    });

    const channel = new FakeChannel();
    const client = new DiscordGatewayClient({
      token: "token",
      clientId: "client",
      intents: [],
    });
    const interaction = {
      commandName: "hello",
      isChatInputCommand: () => true,
      client,
      options: new RestOptions({
        options: [{ name: "name", type: ApplicationCommandOptionType.String, value: "world" }],
      }),
      send: (payload: unknown) => channel.send(payload),
    };

    await Effect.runPromise(command.handler(asDiscordInteraction(interaction), client));

    expect(command.name).toBe("hello");
    expect(command.json).toMatchObject({ name: "hello" });
    const text = findComponent(channel.sent[0], (component) => component.type === 10);
    expect(text?.content).toBe("Hello world");
    await Effect.runPromise(client.destroy());
  });

  it("creates a resumable session when the client has a store", async () => {
    const store = await Effect.runPromise(MessageSessionStore.pipe(Effect.provide(layerMemory)));

    const CommandView = Discord.component({
      name: "SessionCommandView",
      props: Schema.Struct({ name: Schema.String }),
      model: Schema.Struct({}),
      message: Schema.Never,
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => Text(h, `Hello ${h.props.name}`),
    });

    const command = SlashCommand.make("hello", {
      description: "Say hello",
      options: {
        name: SlashCommand.string({ description: "Who to greet", required: true }),
      },
      component: CommandView,
    });
    const client = new DiscordGatewayClient({
      token: "token",
      clientId: "client",
      intents: [],
      sessions: store,
    }).addCommands([command]);

    const channel = new FakeChannel();
    await Effect.runPromise(
      command.handler(
        asDiscordInteraction({
          commandName: "hello",
          isChatInputCommand: () => true,
          client,
          options: new RestOptions({
            options: [{ name: "name", type: ApplicationCommandOptionType.String, value: "world" }],
          }),
          send: (payload: unknown) => channel.send(payload),
        }),
        client,
      ),
    );

    const active = await Effect.runPromise(store.listActive);
    expect(active).toHaveLength(1);
    expect(active[0]?.component).toBe("hello");
    expect(active[0]?.props).toEqual({ params: { name: "world" } });
    expect(active[0]?.state).toBeDefined();
    await Effect.runPromise(client.destroy());
  });

  it("resumes a command message after the client restarts", async () => {
    const store = await Effect.runPromise(MessageSessionStore.pipe(Effect.provide(layerMemory)));

    const Clicked = UiSchema.TaggedEnum({ Clicked: {} });
    const View = Discord.component({
      name: "RestartCommandView",
      props: Schema.Struct({}),
      model: Schema.Struct({ count: Schema.Finite }),
      message: Clicked,
    }).make({
      init: () => ({ count: 0 }),
      update: { Clicked: ($) => $.evolve({ count: (count) => count + 1 }) },
      view: (h, model) =>
        Container(h, {
          children: [
            Text(h, `# Count: ${model.count}`),
            ActionRow(h, {
              children: [
                Button(h, { style: "Primary", onClick: Clicked.Clicked(), children: ["+"] }),
              ],
            }),
          ],
        }),
    });

    const command = SlashCommand.make("counter", {
      description: "Count",
      component: View,
    });

    const makeClient = () =>
      new DiscordGatewayClient({
        token: "token",
        clientId: "client",
        intents: [],
        sessions: store,
      }).addCommands([command]);

    const first = makeClient();
    const channel = new FakeChannel();
    await Effect.runPromise(
      command.handler(
        asDiscordInteraction({
          commandName: "counter",
          isChatInputCommand: () => true,
          client: first,
          options: new RestOptions({ options: [] }),
          send: (payload: unknown) => channel.send(payload),
        }),
        first,
      ),
    );
    const customId = findButtonCustomId(channel.sent[0]);
    await Effect.runPromise(first.destroy());

    const second = makeClient();
    const edits: unknown[] = [];
    const message = {
      id: "message",
      channelId: "channel",
      edit: (payload: unknown) =>
        Effect.sync(() => {
          edits.push(payload);
          return message;
        }),
    };
    const interaction = {
      customId,
      client: second,
      message,
      replied: false,
      deferred: false,
      isChatInputCommand: () => false,
      isButton: () => true,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isAutocomplete: () => false,
      isRepliable: () => true,
      reply: () => Effect.undefined,
      deferUpdate: Effect.sync(() => {
        interaction.deferred = true;
      }),
    };

    await Effect.runPromise(second.handleInteraction(asDiscordInteraction(interaction)));

    const text = findComponent(edits[0], (component) => component.type === 10);
    expect(text?.content).toBe("# Count: 1");
    await Effect.runPromise(second.destroy());
  });
});
