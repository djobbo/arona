import {
  MemoryStore,
  MessageSessionStore,
  Reliability,
  type MessageSessionStoreShape,
} from "@arona/core";
import { UiSchema } from "effect/ui";
import { Deferred, Effect, Fiber, Layer, Option, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpBody from "effect/http/HttpBody";
import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it } from "@effect/vitest";
import { type InteractionsClientShape, makeDiscordClient } from "../client/core";
import { ActionRow, Button, Container, Label, Modal, Text, TextInput } from "../components";
import { SlashCommand } from "../commands/slash-command";
import type { AnyComponent } from "../client/core";
import {
  createInteractionsHandler,
  RestModalFields,
  RestOptions,
  type StoredResponse,
  verifyDiscordSignature,
} from "./index";
import { mountSessionMessage } from "../render";
import { DiscordRest } from "../rest";
import { FakeChannel, findButtonCustomId, findComponent } from "../testing";
import * as Discord from "../vocabulary";

const bodyText = (body: HttpBody.HttpBody): string =>
  body._tag === "Uint8Array" ? (body.text ?? new TextDecoder().decode(body.body)) : "";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicDer = publicKey.export({ format: "der", type: "spki" });
const publicHex = (Buffer.isBuffer(publicDer) ? publicDer : Buffer.from(publicDer))
  .subarray(-32)
  .toString("hex");
// The handler enforces the five-minute signature freshness window, so the
// fixture is generated from the current clock instead of a frozen epoch.
const timestamp = String(Math.floor(Date.now() / 1000));

const signedRequest = (body: string): Request => {
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
  return new Request("https://example.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": signature,
      "x-signature-timestamp": timestamp,
    },
    body,
  });
};

const memoryStore = (): Effect.Effect<MessageSessionStoreShape> =>
  MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

const jsonOf = (response: Response): Effect.Effect<unknown> =>
  Effect.promise(() => response.json());

const runHandler = (
  handler: (request: Request) => Effect.Effect<Response, never, DiscordRest>,
  request: Request,
  api: TestDiscordApi,
): Effect.Effect<Response> =>
  handler(request).pipe(
    Effect.provide(
      DiscordRest.layer({ token: Redacted.make("bot-token"), apiBase: api.apiBase }).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, api.client)),
      ),
    ),
  );

const CounterMessage = UiSchema.TaggedEnum({ Clicked: {} });

const Counter = Discord.component({
  name: "HttpCounter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (count) => count + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Count: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.Clicked(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

const textOf = (payload: unknown): string | undefined => {
  const content = findComponent(payload, (component) => component.type === 10)?.content;
  return typeof content === "string" ? content : undefined;
};

interface ApiCall {
  readonly url: string;
  readonly method: string;
  readonly body: string;
}

interface TestDiscordApi {
  readonly calls: ApiCall[];
  readonly apiBase: string;
  readonly client: HttpClient.HttpClient;
}

const startDiscordApi = (): TestDiscordApi => {
  const calls: ApiCall[] = [];
  return {
    calls,
    apiBase: "http://discord.test",
    client: HttpClient.make((request) => {
      calls.push({
        url: request.url,
        method: request.method,
        body: bodyText(request.body),
      });
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ id: "message", channel_id: "channel", flags: 0 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }),
  };
};

const makeClient = (store: MessageSessionStoreShape) =>
  makeDiscordClient(
    {
      build: Option.none(),
    },
    store,
  );

describe("HTTP interactions", () => {
  let api: TestDiscordApi;

  beforeEach(() => {
    api = startDiscordApi();
  });

  it.effect("verifies signatures and answers PING", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const client = makeClient(store);
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
      });

      const body = JSON.stringify({ id: "1", application_id: "app", type: 1, token: "t" });
      const response = yield* runHandler(handler, signedRequest(body), api);
      expect(response.status).toBe(200);
      expect(yield* jsonOf(response)).toEqual({ type: 1 });

      const rejected = yield* runHandler(
        handler,
        new Request("https://example.test/interactions", {
          method: "POST",
          body,
        }),
        api,
      );
      expect(rejected.status).toBe(401);
      yield* client.closeRoots;
    }),
  );

  it.effect("rejects a body above the configured limit before verification", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const client = makeClient(store);
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        maxBodyBytes: 64,
      });

      const body = JSON.stringify({
        id: "1",
        application_id: "app",
        type: 1,
        token: "t",
        padding: "x".repeat(128),
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      expect(response.status).toBe(413);
      expect(api.calls).toHaveLength(0);
      yield* client.closeRoots;
    }),
  );

  it.effect("resumes a component inline and returns the update as the response", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const first = yield* mountSessionMessage(
        channel.asRef(),
        Counter,
        {},
        {
          componentKey: "HttpCounter",
          sessionProps: {},
        },
      ).pipe(Effect.provideService(MessageSessionStore, store));
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.root.close;

      const client = makeClient(store);
      client.registerComponent("HttpCounter", Counter as AnyComponent);
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
      });

      const body = JSON.stringify({
        id: "interaction-1",
        application_id: "app",
        type: 3,
        token: "interaction-token",
        data: { custom_id: customId, component_type: 2 },
        message: { id: "message", channel_id: "channel", flags: 0 },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      expect(response.status).toBe(200);
      const payload = (yield* jsonOf(response)) as { type: number; data: unknown };
      expect(payload.type).toBe(7);
      expect(textOf(payload.data)).toBe("# Count: 1");
      expect(api.calls).toHaveLength(0);
      yield* client.closeRoots;
    }),
  );

  it.live("defers when the first frame misses its budget", () =>
    Effect.gen(function* () {
      let handled = false;
      const client: InteractionsClientShape = {
        handleInteraction: () =>
          Effect.sleep("60 millis").pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                handled = true;
              }),
            ),
          ),
        closeRoots: Effect.void,
        addRoot: () => {},
        removeInteractionListener: () => {},
      };
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        firstFrameTimeout: 10,
      });

      const body = JSON.stringify({
        id: "interaction-slow",
        application_id: "app",
        type: 2,
        token: "interaction-token",
        channel_id: "channel",
        data: { name: "hello", options: [], resolved: {} },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      expect(yield* jsonOf(response)).toEqual({ type: 5 });

      yield* Effect.sleep("120 millis");
      expect(handled).toBe(true);
      expect(api.calls).toHaveLength(0);
    }),
  );

  it.live("keeps a response that raced the first-frame budget", () =>
    Effect.gen(function* () {
      let handled = false;
      const client: InteractionsClientShape = {
        handleInteraction: (interaction) =>
          Effect.gen(function* () {
            yield* Effect.sleep("20 millis");
            yield* interaction.reply({ components: [] });
            handled = true;
          }).pipe(Effect.ignoreCause),
        closeRoots: Effect.void,
        addRoot: () => {},
        removeInteractionListener: () => {},
      };
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        firstFrameTimeout: 30,
      });

      const body = JSON.stringify({
        id: "interaction-race",
        application_id: "app",
        type: 2,
        token: "interaction-token",
        channel_id: "channel",
        data: { name: "hello", options: [], resolved: {} },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      const payload = (yield* jsonOf(response)) as { type: number };
      expect(payload.type).toBe(4);
      expect(handled).toBe(true);
      expect(api.calls).toHaveLength(0);
    }),
  );

  it.effect("closes non-session roots after an interaction", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const client = makeClient(store);
      let closed = false;
      client.addRoot({
        uuid: "plain-root",
        close: Effect.sync(() => {
          closed = true;
        }),
        interactionListener: () => Effect.void,
      });

      const handler = createInteractionsHandler({ client, publicKey: publicHex });
      const body = JSON.stringify({
        id: "interaction-plain",
        application_id: "app",
        type: 3,
        token: "interaction-token",
        data: { custom_id: "foreign-button", component_type: 2 },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);

      expect(response.status).toBe(200);
      expect(closed).toBe(true);
    }),
  );

  it.effect("returns an inline command message as the initial response", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const CommandView = Discord.component({
        name: "InlineHttpCommandView",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => Text(h, "Inline hello"),
      });
      const command = SlashCommand.make("hello", {
        description: "Say hello",
        component: CommandView,
      });
      const client = makeDiscordClient(
        {
          commands: [command],
          build: Option.none(),
        },
        store,
      );
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
      });

      const body = JSON.stringify({
        id: "interaction-inline",
        application_id: "app",
        type: 2,
        token: "interaction-token",
        channel_id: "channel",
        data: { name: "hello", options: [], resolved: {} },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      const payload = (yield* jsonOf(response)) as { type: number; data: unknown };
      expect(payload.type).toBe(4);
      expect(textOf(payload.data)).toBe("Inline hello");

      const active = (yield* store.listActive({ limit: 10 })).sessions;
      expect(active).toHaveLength(1);
      yield* client.closeRoots;
    }),
  );

  it.effect("supports an inline modal from a component and resumes the modal submit", () =>
    Effect.gen(function* () {
      const FormMessage = UiSchema.TaggedEnum({
        Open: {},
        Submitted: { value: Schema.String },
      });
      const Form = Discord.component({
        name: "HttpForm",
        model: Schema.Struct({ open: Schema.Boolean, submitted: Schema.String }),
        message: FormMessage,
      }).make({
        init: () => ({ open: false, submitted: "" }),
        update: {
          Open: ($) => $.evolve({ open: true }),
          Submitted: ($, message) => $.evolve({ open: false, submitted: message.value }),
        },
        view: (h, model) =>
          Container(h, {
            children: [
              Text(h, model.submitted === "" ? "Form" : `Submitted ${model.submitted}`),
              ActionRow(h, {
                children: [
                  Button(h, {
                    style: "Primary",
                    onClick: FormMessage.Open(),
                    children: ["Open"],
                  }),
                ],
              }),
              model.open
                ? Modal(h, {
                    title: "Edit",
                    onSubmit: (payload: any) =>
                      FormMessage.Submitted({ value: payload.values.name ?? "" }),
                    children: [
                      Label(h, {
                        label: "Name",
                        children: [TextInput(h, { name: "name" })],
                      }),
                    ],
                  })
                : false,
            ],
          }),
      });

      const store = yield* memoryStore();
      const channel = new FakeChannel();
      const first = yield* mountSessionMessage(
        channel.asRef(),
        Form,
        {},
        {
          componentKey: "HttpForm",
          sessionProps: {},
        },
      ).pipe(Effect.provideService(MessageSessionStore, store));
      const customId = findButtonCustomId(channel.sent[0]);
      yield* first.root.close;

      const client = makeClient(store);
      client.registerComponent("HttpForm", Form as AnyComponent);
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
      });

      const openBody = JSON.stringify({
        id: "interaction-open",
        application_id: "app",
        type: 3,
        token: "open-token",
        data: { custom_id: customId, component_type: 2 },
        message: { id: "message", channel_id: "channel", flags: 0 },
      });
      const opened = (yield* jsonOf(yield* runHandler(handler, signedRequest(openBody), api))) as {
        type: number;
        data: any;
      };
      expect(opened.type).toBe(9);
      expect(opened.data.title).toBe("Edit");

      const input = findComponent(opened.data, (component) => component.type === 4);
      const inputId = input?.custom_id;
      expect(typeof inputId).toBe("string");

      const submitBody = JSON.stringify({
        id: "interaction-submit",
        application_id: "app",
        type: 5,
        token: "submit-token",
        data: {
          custom_id: opened.data.custom_id,
          components: [
            {
              type: 18,
              component: { type: 4, custom_id: inputId, value: "Ada" },
            },
          ],
        },
        message: { id: "message", channel_id: "channel", flags: 0 },
      });
      const submitted = (yield* jsonOf(
        yield* runHandler(handler, signedRequest(submitBody), api),
      )) as {
        type: number;
        data: unknown;
      };
      expect(submitted.type).toBe(7);
      expect(textOf(submitted.data)).toBe("Submitted Ada");
      yield* client.closeRoots;
    }),
  );

  it.effect("answers autocomplete from the focused option", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const client = makeClient(store);
      let focused: string | undefined;
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        autocomplete: (interaction) =>
          Effect.sync(() => {
            focused = interaction.options.getFocused()?.name;
            return [{ name: "Ada", value: "ada" }];
          }),
      });

      const body = JSON.stringify({
        id: "interaction-autocomplete",
        application_id: "app",
        type: 4,
        token: "interaction-token",
        data: {
          name: "hello",
          options: [{ name: "query", type: 3, value: "a", focused: true }],
        },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      expect(yield* jsonOf(response)).toEqual({
        type: 8,
        data: { choices: [{ name: "Ada", value: "ada" }] },
      });
      expect(focused).toBe("query");
      yield* client.closeRoots;
    }),
  );

  it.effect("defers a command and finishes through the REST original response", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();

      const CommandView = Discord.component({
        name: "HttpCommandView",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => Text(h, "Hello from HTTP"),
      });

      const command = SlashCommand.make("hello", {
        description: "Say hello",
        component: CommandView,
      });

      const client = makeDiscordClient(
        {
          commands: [command],
          build: Option.none(),
        },
        store,
      );
      let pending: Effect.Effect<void> = Effect.void;
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        defer: true,
        background: (work) =>
          Effect.sync(() => {
            pending = work;
          }),
      });

      const body = JSON.stringify({
        id: "interaction-2",
        application_id: "app",
        type: 2,
        token: "interaction-token",
        channel_id: "channel",
        data: { name: "hello", options: [], resolved: {} },
      });
      const response = yield* runHandler(handler, signedRequest(body), api);
      expect(response.status).toBe(200);
      expect(yield* jsonOf(response)).toEqual({ type: 5 });
      yield* pending;

      expect(api.calls).toHaveLength(1);
      expect(api.calls[0]?.method).toBe("PATCH");
      expect(api.calls[0]?.url).toContain("/webhooks/app/interaction-token/messages/@original");
      expect(api.calls[0]?.body).toContain("Hello from HTTP");

      const active = (yield* store.listActive({ limit: 10 })).sessions;
      expect(active).toHaveLength(1);
      expect(active[0]?.component).toBe("hello");
      yield* client.closeRoots;
    }),
  );

  it("reads modal fields and command options from raw payloads", () => {
    const fields = new RestModalFields({
      components: [
        { type: 18, component: { type: 4, custom_id: "name", value: "Ada" } },
        { type: 18, component: { type: 23, custom_id: "newsletter", value: true } },
        {
          type: 18,
          component: {
            type: 22,
            custom_id: "plans",
            values: ["free", "pro"],
          },
        },
        {
          type: 18,
          component: { type: 21, custom_id: "plan", value: "pro" },
        },
      ],
      resolved: {
        users: { u1: { id: "u1", username: "ada" } },
        roles: { r1: { id: "r1", name: "admin" } },
      },
    });
    expect(fields.getTextInputValue("name")).toBe("Ada");
    expect(fields.getCheckbox("newsletter")).toBe(true);
    expect(fields.getCheckboxGroup("plans")).toEqual(["free", "pro"]);
    expect(fields.getRadioGroup("plan")).toBe("pro");

    const options = new RestOptions({
      options: [
        { name: "name", type: 3, value: "Ada" },
        { name: "count", type: 4, value: 2 },
        { name: "user", type: 6, value: "u1" },
      ],
      resolved: { users: { u1: { id: "u1", username: "ada" } } },
    });
    expect(options.getString("name")).toBe("Ada");
    expect(options.getInteger("count")).toBe(2);
    expect(options.getUser("user")).toMatchObject({ id: "u1", username: "ada" });
  });

  it.effect("exposes the verification helper on its own", () =>
    Effect.gen(function* () {
      const body = JSON.stringify({ type: 1 });
      const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
      expect(
        yield* verifyDiscordSignature({
          publicKey: publicHex,
          signature,
          timestamp,
          body,
        }),
      ).toBe(true);
      expect(
        yield* verifyDiscordSignature({
          publicKey: publicHex,
          signature,
          timestamp: "1",
          body,
        }),
      ).toBe(false);
    }),
  );
});

describe("HTTP interaction reliability", () => {
  const interactionBody = (id: string): string =>
    JSON.stringify({
      id,
      application_id: "app",
      type: 2,
      token: "interaction-token",
      channel_id: "channel",
      data: { name: "hello", options: [], resolved: {} },
    });

  it.effect("processes a redelivered interaction once and replays its response", () =>
    Effect.gen(function* () {
      const api = startDiscordApi();
      let handled = 0;
      const client: InteractionsClientShape = {
        handleInteraction: (interaction) =>
          Effect.gen(function* () {
            handled += 1;
            yield* interaction.reply({ components: [] });
          }).pipe(Effect.ignoreCause),
        closeRoots: Effect.void,
        addRoot: () => {},
        removeInteractionListener: () => {},
      };
      const dedupe = yield* Reliability.makeSingleFlight<string, StoredResponse, never>({
        capacity: 10,
        timeToLive: "1 minute",
      });
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        dedupe,
      });

      const body = interactionBody("interaction-dedupe");
      const first = yield* runHandler(handler, signedRequest(body), api);
      const firstPayload = yield* jsonOf(first);
      const second = yield* runHandler(handler, signedRequest(body), api);

      expect(yield* jsonOf(second)).toEqual(firstPayload);
      expect(handled).toBe(1);
      expect(api.calls).toHaveLength(0);
    }),
  );

  it.effect("answers 429 when the admission gate is full", () =>
    Effect.gen(function* () {
      const api = startDiscordApi();
      const release = yield* Deferred.make<void>();
      const client: InteractionsClientShape = {
        handleInteraction: () => Deferred.await(release),
        closeRoots: Effect.void,
        addRoot: () => {},
        removeInteractionListener: () => {},
      };
      const gate = yield* Reliability.makeGate({ concurrency: 1, capacity: 1 });
      const handler = createInteractionsHandler({
        client,
        publicKey: publicHex,
        gate,
      });

      const first = yield* Effect.forkChild(
        runHandler(handler, signedRequest(interactionBody("interaction-busy")), api),
      );
      for (let attempt = 0; attempt < 100 && (yield* gate.inFlight) === 0; attempt += 1) {
        yield* Effect.yieldNow;
      }
      expect(yield* gate.inFlight).toBe(1);

      const second = yield* runHandler(
        handler,
        signedRequest(interactionBody("interaction-shed")),
        api,
      );
      expect(second.status).toBe(429);
      expect(second.headers.get("retry-after")).toBe("1");

      yield* Deferred.succeed(release, undefined);
      const firstResponse = yield* Fiber.join(first);
      expect(firstResponse.status).toBe(200);
    }),
  );

  it.effect("answers a failed inline interaction with the failure reply", () =>
    Effect.gen(function* () {
      const api = startDiscordApi();
      const client: InteractionsClientShape = {
        handleInteraction: () => Effect.die(new Error("component exploded")),
        closeRoots: Effect.void,
        addRoot: () => {},
        removeInteractionListener: () => {},
      };
      const handler = createInteractionsHandler({ client, publicKey: publicHex });

      const response = yield* runHandler(
        handler,
        signedRequest(interactionBody("interaction-fails")),
        api,
      );
      const payload = yield* jsonOf(response);
      expect(response.status).toBe(200);
      expect(payload).toMatchObject({
        type: 4,
        data: { content: expect.stringContaining("This interaction failed") },
      });
    }),
  );
});
