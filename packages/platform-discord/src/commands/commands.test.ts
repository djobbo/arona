import { MemoryStore, MessageSessionStore } from "@arona/core";
import { Command, UiSchema } from "effect/ui";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { ActionRow, Button, Container, Text } from "../components";
import { makeDiscordClient } from "../client/core";
import { RestOptions } from "../http";
import { asDiscordInteraction, FakeChannel, findButtonCustomId, findComponent } from "../testing";
import * as Discord from "../vocabulary";
import { ApplicationCommandOptionType } from "../model";
import { SlashCommand } from "./slash-command";
import { DiscordRest } from "../rest";
import { commandBodies, commandRoute, commandSummaries, fetchGuildName } from "./reload-commands";

describe("reload command helpers", () => {
  const command = {
    name: "ping",
    json: { type: 1, name: "ping", description: "Ping" },
  };

  it("uses guild routes when a dev guild is set", () => {
    expect(commandRoute({ clientId: "client", devGuildId: Option.some("guild") })).toBe(
      "/applications/client/guilds/guild/commands",
    );
    expect(commandRoute({ clientId: "client", devGuildId: Option.none() })).toBe(
      "/applications/client/commands",
    );
  });

  it("maps command definitions to JSON bodies", () => {
    const bodies = commandBodies([
      command,
      { name: "pong", json: { type: 1, name: "pong", description: "Pong" } },
    ]);
    const nameOf = (body: unknown): string | undefined => {
      if (typeof body !== "object" || body === null || !("name" in body)) return undefined;
      return typeof body["name"] === "string" ? body["name"] : undefined;
    };
    expect(bodies.map(nameOf)).toEqual(["ping", "pong"]);
  });

  it("does not send an invalid entry for a command without registration JSON", () => {
    expect(commandBodies([command, { name: "broken" }])).toEqual([command.json]);
  });

  it("summarizes command names and their arguments", () => {
    const search = {
      name: "search",
      json: {
        type: 1,
        name: "search",
        description: "Search",
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: "query",
            description: "Query",
            required: true,
          },
          {
            type: ApplicationCommandOptionType.Integer,
            name: "limit",
            description: "Limit",
          },
        ],
      },
    };

    expect(commandSummaries([command, search])).toEqual([
      "ping",
      "search(query:string!, limit:integer)",
    ]);
  });

  it.effect("does not fetch a guild name without a dev guild", () =>
    Effect.gen(function* () {
      const rest = yield* DiscordRest;
      const name = yield* fetchGuildName({ devGuildId: Option.none(), rest });
      expect(name).toBeUndefined();
    }).pipe(Effect.provide(DiscordRest.layerFetch({ token: Redacted.make("t") }))),
  );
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

  it.effect("renders the component with the command params as props", () =>
    Effect.gen(function* () {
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
      const client = makeDiscordClient();
      const interaction = {
        commandName: "hello",
        isChatInputCommand: () => true,
        client,
        options: new RestOptions({
          options: [{ name: "name", type: ApplicationCommandOptionType.String, value: "world" }],
        }),
        send: (payload: unknown) => channel.send(payload),
      };

      yield* command.handler(asDiscordInteraction(interaction), client);

      expect(command.name).toBe("hello");
      expect(command.json).toMatchObject({ name: "hello" });
      const text = findComponent(channel.sent[0], (component) => component.type === 10);
      expect(text?.content).toBe("Hello world");
      yield* client.closeRoots;
    }),
  );

  it.effect("creates a resumable session when the client has a store", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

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
      const client = makeDiscordClient(
        {
          commands: [command],
          build: Option.none(),
        },
        store,
      );

      const channel = new FakeChannel();
      yield* command.handler(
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
      );

      const active = (yield* store.listActive({ limit: 10 })).sessions;
      expect(active).toHaveLength(1);
      expect(active[0]?.component).toBe("hello");
      expect(active[0]?.props).toEqual({ params: { name: "world" } });
      expect(active[0]?.state).toBeDefined();
      yield* client.closeRoots;
    }),
  );

  it.effect("resumes a command message after the client restarts", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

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
        makeDiscordClient({ commands: [command], build: Option.none() }, store);

      const first = makeClient();
      const channel = new FakeChannel();
      yield* command.handler(
        asDiscordInteraction({
          commandName: "counter",
          isChatInputCommand: () => true,
          client: first,
          options: new RestOptions({ options: [] }),
          send: (payload: unknown) => channel.send(payload),
        }),
        first,
      );
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.closeRoots;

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

      yield* second.handleInteraction(asDiscordInteraction(interaction));

      const text = findComponent(edits[0], (component) => component.type === 10);
      expect(text?.content).toBe("# Count: 1");
      yield* second.closeRoots;
    }),
  );

  it.live("provides the command layer when a session resumes", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

      class Greeting extends Context.Service<Greeting, { readonly value: string }>()(
        "commands.test/Greeting",
      ) {}

      const Message = UiSchema.TaggedEnum({
        Clicked: {},
        Loaded: { value: Schema.String },
      });

      class LoadGreeting extends Command.Service<LoadGreeting>()("commands.test/LoadGreeting", {
        args: {},
        success: Message,
        error: Schema.Never,
      }) {
        static readonly layer = this.toLayer(
          Effect.gen(function* () {
            const greeting = yield* Greeting;
            return () => Effect.succeed(Message.Loaded({ value: greeting.value }));
          }),
        );
      }

      const View = Discord.component({
        name: "LayerResumeView",
        props: Schema.Struct({}),
        model: Schema.Struct({ value: Schema.String }),
        message: Message,
      }).make({
        init: () => ({ value: "pending" }),
        update: {
          Clicked: ($) => $.run(LoadGreeting.make({})),
          Loaded: ($, message) => $.set({ value: message.value }),
        },
        view: (h, model) =>
          Container(h, {
            children: [
              Text(h, model.value),
              ActionRow(h, {
                children: [
                  Button(h, { style: "Primary", onClick: Message.Clicked(), children: ["load"] }),
                ],
              }),
            ],
          }),
      });

      const command = SlashCommand.provide(
        SlashCommand.make("label", {
          description: "Load a label",
          component: View,
        }),
        LoadGreeting.layer.pipe(Layer.provide(Layer.succeed(Greeting, { value: "hello" }))),
      );

      const makeClient = () =>
        makeDiscordClient({ commands: [command], build: Option.none() }, store);

      const first = makeClient();
      const channel = new FakeChannel();
      yield* command.handler(
        asDiscordInteraction({
          commandName: "label",
          isChatInputCommand: () => true,
          client: first,
          options: new RestOptions({ options: [] }),
          send: (payload: unknown) => channel.send(payload),
        }),
        first,
      );
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.closeRoots;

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

      yield* second.handleInteraction(asDiscordInteraction(interaction));
      yield* Effect.sleep("20 millis");

      const text = findComponent(edits.at(-1), (component) => component.type === 10);
      expect(text?.content).toBe("hello");
      yield* second.closeRoots;
    }),
  );
});
