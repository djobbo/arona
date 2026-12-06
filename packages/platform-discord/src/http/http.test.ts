import {
  MemoryStore,
  MessageSessionStore,
  Reliability,
  type MessageSessionStoreShape,
} from "@arona/core";
import { UiSchema } from "effect/ui";
import { Deferred, Effect, Exit, Option, Redacted, Schema } from "effect";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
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

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicDer = publicKey.export({ format: "der", type: "spki" });
const publicHex = (Buffer.isBuffer(publicDer) ? publicDer : Buffer.from(publicDer))
  .subarray(-32)
  .toString("hex");
const timestamp = "1700000000";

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

const memoryStore = (): Promise<MessageSessionStoreShape> =>
  Effect.runPromise(MessageSessionStore.pipe(Effect.provide(MemoryStore.layer())));

const runHandler = (
  handler: (request: Request) => Effect.Effect<Response, never, DiscordRest>,
  request: Request,
  apiBase?: string,
): Promise<Response> =>
  Effect.runPromise(
    handler(request).pipe(
      Effect.provide(
        DiscordRest.layerFetch({
          token: Redacted.make("bot-token"),
          ...(apiBase === undefined ? {} : { apiBase }),
        }),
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
  close(): Promise<void>;
}

const startDiscordApi = async (): Promise<TestDiscordApi> => {
  const calls: ApiCall[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      calls.push({
        url: request.url ?? "",
        method: request.method ?? "GET",
        body,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "message", channel_id: "channel", flags: 0 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No test port");
  return {
    calls,
    apiBase: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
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

  beforeEach(async () => {
    api = await startDiscordApi();
  });

  afterEach(async () => {
    await api.close();
  });

  it("verifies signatures and answers PING", async () => {
    const store = await memoryStore();
    const client = makeClient(store);
    const handler = createInteractionsHandler({
      client,
      publicKey: publicHex,
    });

    const body = JSON.stringify({ id: "1", application_id: "app", type: 1, token: "t" });
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: 1 });

    const rejected = await runHandler(
      handler,
      new Request("https://example.test/interactions", {
        method: "POST",
        body,
      }),
      api.apiBase,
    );
    expect(rejected.status).toBe(401);
    await Effect.runPromise(client.closeRoots);
  });

  it("rejects a body above the configured limit before verification", async () => {
    const store = await memoryStore();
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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    expect(response.status).toBe(413);
    expect(api.calls).toHaveLength(0);
    await Effect.runPromise(client.closeRoots);
  });

  it("resumes a component inline and returns the update as the response", async () => {
    const store = await memoryStore();
    const channel = new FakeChannel();
    const first = await Effect.runPromise(
      mountSessionMessage(
        channel.asRef(),
        Counter,
        {},
        {
          componentKey: "HttpCounter",
          sessionProps: {},
        },
      ).pipe(Effect.provideService(MessageSessionStore, store)),
    );
    const customId = findButtonCustomId(channel.sent[0]);
    await Effect.runPromise(first.root.close);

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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { type: number; data: unknown };
    expect(payload.type).toBe(7);
    expect(textOf(payload.data)).toBe("# Count: 1");
    expect(api.calls).toHaveLength(0);
    await Effect.runPromise(client.closeRoots);
  });

  it("processes a redelivered interaction once and replays its response", async () => {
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
    const dedupe = await Effect.runPromise(
      Reliability.makeSingleFlight<string, StoredResponse, never>({
        capacity: 10,
        timeToLive: "1 minute",
      }),
    );
    const handler = createInteractionsHandler({
      client,
      publicKey: publicHex,
      dedupe,
    });

    const body = JSON.stringify({
      id: "interaction-dedupe",
      application_id: "app",
      type: 2,
      token: "interaction-token",
      channel_id: "channel",
      data: { name: "hello", options: [], resolved: {} },
    });
    const first = await runHandler(handler, signedRequest(body), api.apiBase);
    const firstPayload = await first.json();
    const second = await runHandler(handler, signedRequest(body), api.apiBase);

    expect(await second.json()).toEqual(firstPayload);
    expect(handled).toBe(1);
    expect(api.calls).toHaveLength(0);
  });

  it("answers 429 when the admission gate is full", async () => {
    const release = Deferred.makeUnsafe<void>();
    const client: InteractionsClientShape = {
      handleInteraction: () => Deferred.await(release),
      closeRoots: Effect.void,
      addRoot: () => {},
      removeInteractionListener: () => {},
    };
    const gate = await Effect.runPromise(Reliability.makeGate({ concurrency: 1, capacity: 1 }));
    const handler = createInteractionsHandler({
      client,
      publicKey: publicHex,
      gate,
    });
    const body = (id: string) =>
      JSON.stringify({
        id,
        application_id: "app",
        type: 2,
        token: "interaction-token",
        channel_id: "channel",
        data: { name: "hello", options: [], resolved: {} },
      });

    const first = runHandler(handler, signedRequest(body("interaction-busy")), api.apiBase);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await runHandler(handler, signedRequest(body("interaction-shed")), api.apiBase);

    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("1");

    Deferred.doneUnsafe(release, Exit.void);
    const firstResponse = await first;
    expect(firstResponse.status).toBe(200);
  });

  it("answers a failed inline interaction with the failure reply", async () => {
    const client: InteractionsClientShape = {
      handleInteraction: () => Effect.die(new Error("component exploded")),
      closeRoots: Effect.void,
      addRoot: () => {},
      removeInteractionListener: () => {},
    };
    const handler = createInteractionsHandler({ client, publicKey: publicHex });
    const body = JSON.stringify({
      id: "interaction-fails",
      application_id: "app",
      type: 2,
      token: "interaction-token",
      channel_id: "channel",
      data: { name: "hello", options: [], resolved: {} },
    });

    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    const payload = (await response.json()) as {
      type: number;
      data?: { content?: string };
    };

    expect(response.status).toBe(200);
    expect(payload.type).toBe(4);
    expect(payload.data?.content).toContain("This interaction failed");
  });

  it("defers when the first frame misses its budget", async () => {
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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    expect(await response.json()).toEqual({ type: 5 });

    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(handled).toBe(true);
    expect(api.calls).toHaveLength(0);
  });

  it("keeps a response that raced the first-frame budget", async () => {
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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    const payload = (await response.json()) as { type: number };
    expect(payload.type).toBe(4);
    expect(handled).toBe(true);
    expect(api.calls).toHaveLength(0);
  });

  it("closes non-session roots after an interaction", async () => {
    const store = await memoryStore();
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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);

    expect(response.status).toBe(200);
    expect(closed).toBe(true);
  });

  it("returns an inline command message as the initial response", async () => {
    const store = await memoryStore();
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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    const payload = (await response.json()) as { type: number; data: unknown };
    expect(payload.type).toBe(4);
    expect(textOf(payload.data)).toBe("Inline hello");

    const active = (await Effect.runPromise(store.listActive({ limit: 10 }))).sessions;
    expect(active).toHaveLength(1);
    await Effect.runPromise(client.closeRoots);
  });

  it("supports an inline modal from a component and resumes the modal submit", async () => {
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

    const store = await memoryStore();
    const channel = new FakeChannel();
    const first = await Effect.runPromise(
      mountSessionMessage(
        channel.asRef(),
        Form,
        {},
        {
          componentKey: "HttpForm",
          sessionProps: {},
        },
      ).pipe(Effect.provideService(MessageSessionStore, store)),
    );
    const customId = findButtonCustomId(channel.sent[0]);
    await Effect.runPromise(first.root.close);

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
    const opened = (await (
      await runHandler(handler, signedRequest(openBody), api.apiBase)
    ).json()) as {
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
    const submitted = (await (
      await runHandler(handler, signedRequest(submitBody), api.apiBase)
    ).json()) as {
      type: number;
      data: unknown;
    };
    expect(submitted.type).toBe(7);
    expect(textOf(submitted.data)).toBe("Submitted Ada");
    await Effect.runPromise(client.closeRoots);
  });

  it("answers autocomplete from the focused option", async () => {
    const store = await memoryStore();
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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    expect(await response.json()).toEqual({
      type: 8,
      data: { choices: [{ name: "Ada", value: "ada" }] },
    });
    expect(focused).toBe("query");
    await Effect.runPromise(client.closeRoots);
  });

  it("defers a command and finishes through the REST original response", async () => {
    const store = await memoryStore();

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
    const response = await runHandler(handler, signedRequest(body), api.apiBase);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: 5 });
    await Effect.runPromise(pending);

    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.method).toBe("PATCH");
    expect(api.calls[0]?.url).toContain("/webhooks/app/interaction-token/messages/@original");
    expect(api.calls[0]?.body).toContain("Hello from HTTP");

    const active = (await Effect.runPromise(store.listActive({ limit: 10 }))).sessions;
    expect(active).toHaveLength(1);
    expect(active[0]?.component).toBe("hello");
    await Effect.runPromise(client.closeRoots);
  });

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

  it("exposes the verification helper on its own", async () => {
    const body = JSON.stringify({ type: 1 });
    const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
    expect(
      await Effect.runPromise(
        verifyDiscordSignature({
          publicKey: publicHex,
          signature,
          timestamp,
          body,
        }),
      ),
    ).toBe(true);
    expect(
      await Effect.runPromise(
        verifyDiscordSignature({
          publicKey: publicHex,
          signature,
          timestamp: "1",
          body,
        }),
      ),
    ).toBe(false);
  });
});
