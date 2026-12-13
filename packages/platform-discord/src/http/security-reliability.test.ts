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
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import { type InteractionsClientShape, makeDiscordClient } from "../client/core";
import { ActionRow, Button, Container, Text } from "../components";
import { mountSessionMessage } from "../render";
import { DiscordRest } from "../rest";
import { FakeChannel, findButtonCustomId, findComponent } from "../testing";
import * as Discord from "../vocabulary";
import { createInteractionsHandler, type StoredResponse } from "./index";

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
      new Response(JSON.stringify({ id: "message", channel_id: "channel", flags: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ),
  ),
);

const restLayer = DiscordRest.layer({
  token: Redacted.make("bot-token"),
  apiBase: "http://discord.test",
}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttp)));

const signedRequestAt = (body: string, seconds: number): Request => {
  const signature = sign(null, Buffer.from(`${seconds}${body}`), privateKey).toString("hex");
  return new Request("https://example.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": signature,
      "x-signature-timestamp": String(seconds),
    },
    body,
  });
};

const signedRequest = (body: string): Request => signedRequestAt(body, nowSeconds());

const runHandler =
  (handler: (request: Request) => Effect.Effect<Response, never, DiscordRest>) =>
  (request: Request): Effect.Effect<Response> =>
    handler(request).pipe(Effect.provide(restLayer));

const jsonOf = (response: Response): Effect.Effect<unknown> =>
  Effect.promise(() => response.json());

const typeOf = (payload: unknown): number | undefined => {
  if (typeof payload !== "object" || payload === null) return undefined;
  const type = Reflect.get(payload, "type");
  return typeof type === "number" ? type : undefined;
};

const dataOf = (payload: unknown): unknown =>
  typeof payload === "object" && payload !== null ? Reflect.get(payload, "data") : undefined;

const textOf = (payload: unknown): string | undefined => {
  const content = findComponent(payload, (component) => component.type === 10)?.["content"];
  return typeof content === "string" ? content : undefined;
};

const memoryStore = (): Effect.Effect<MessageSessionStoreShape> =>
  MessageSessionStore.pipe(Effect.provide(MemoryStore.layer()));

const makeClient = (store: MessageSessionStoreShape) =>
  makeDiscordClient({ build: Option.none() }, store);

const makeDedupe = (): Effect.Effect<Reliability.SingleFlight<string, StoredResponse, never>> =>
  Reliability.makeSingleFlight<string, StoredResponse, never>({
    capacity: 10,
    timeToLive: "1 minute",
  });

const recordOf = (store: MessageSessionStoreShape, id: string) =>
  store
    .get(id)
    .pipe(
      Effect.flatMap((found) =>
        Option.isSome(found)
          ? Effect.succeed(found.value)
          : Effect.die(new Error(`Missing session ${id}`)),
      ),
    );

const Clicked = UiSchema.TaggedEnum({ Clicked: {} });

const COMPONENT_KEY = "SecurityReliabilityCounter";

const Counter = Discord.component({
  name: COMPONENT_KEY,
  model: Schema.Struct({ count: Schema.Finite }),
  message: Clicked,
}).make({
  init: () => ({ count: 0 }),
  update: { Clicked: ($) => $.evolve({ count: (count) => count + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Step: ${model.count}`),
        ActionRow(h, {
          children: [Button(h, { style: "Primary", onClick: Clicked.Clicked(), children: ["+"] })],
        }),
      ],
    }),
});

/** Mounts the counter, closes the in-process root, and returns the press id. */
const mountCounter = (store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    const channel = new FakeChannel();
    const mounted = yield* mountSessionMessage(
      channel.asRef(),
      Counter,
      {},
      { componentKey: COMPONENT_KEY, sessionProps: {} },
    ).pipe(Effect.provideService(MessageSessionStore, store));
    const customId = findButtonCustomId(channel.sent[0]);
    yield* mounted.root.close;
    return { session: mounted.session, customId };
  });

const pressBody = (id: string, customId: string, messageId = "message"): string =>
  JSON.stringify({
    id,
    application_id: "app",
    type: 3,
    token: "interaction-token",
    channel_id: "channel",
    data: { custom_id: customId, component_type: 2 },
    message: { id: messageId, channel_id: "channel", flags: 0 },
  });

const commandBody = (id: string): string =>
  JSON.stringify({
    id,
    application_id: "app",
    type: 2,
    token: "interaction-token",
    channel_id: "channel",
    data: { name: "hello", options: [], resolved: {} },
  });

const blockedClient = (
  onCall: () => void,
  release: Deferred.Deferred<void>,
): InteractionsClientShape => ({
  handleInteraction: () =>
    Effect.sync(onCall).pipe(Effect.andThen(Deferred.await(release)), Effect.asVoid),
  closeRoots: Effect.void,
  addRoot: () => {},
  removeInteractionListener: () => {},
});

describe("security and reliability together", () => {
  it.effect("replays a duplicate delivery and records the durable interaction id", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const { session, customId } = yield* mountCounter(store);
      const client = makeClient(store);
      client.registerComponent(COMPONENT_KEY, Counter);
      const handler = runHandler(
        createInteractionsHandler({ client, publicKey: publicHex, dedupe: yield* makeDedupe() }),
      );

      const body = pressBody("interaction-duplicate", customId);
      const first = yield* handler(signedRequest(body));
      const firstPayload = yield* jsonOf(first);
      expect(typeOf(firstPayload)).toBe(7);
      expect(textOf(dataOf(firstPayload))).toBe("# Step: 1");

      const stored = yield* recordOf(store, session.id);
      expect(stored.version).toBe(1);
      expect(stored.lastInteractionId).toBe("interaction-duplicate");

      // The reliability ledger answers the redelivery without resuming a root.
      const duplicate = yield* handler(signedRequest(body));
      expect(yield* jsonOf(duplicate)).toEqual(firstPayload);
      const after = yield* recordOf(store, session.id);
      expect(after.version).toBe(1);
      expect(after.lastInteractionId).toBe("interaction-duplicate");

      yield* client.closeRoots;
    }),
  );

  it.effect("keeps durable idempotency when the in-memory dedupe cache is cold", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const { session, customId } = yield* mountCounter(store);
      const body = pressBody("interaction-cold-cache", customId);

      // One process answers the press and commits the interaction id.
      const firstClient = makeClient(store);
      firstClient.registerComponent(COMPONENT_KEY, Counter);
      const firstHandler = runHandler(
        createInteractionsHandler({
          client: firstClient,
          publicKey: publicHex,
          dedupe: yield* makeDedupe(),
        }),
      );
      const first = yield* firstHandler(signedRequest(body));
      const firstPayload = yield* jsonOf(first);
      expect(typeOf(firstPayload)).toBe(7);
      yield* firstClient.closeRoots;

      // A different process has an empty ledger but the same durable store.
      const coldClient = makeClient(store);
      coldClient.registerComponent(COMPONENT_KEY, Counter);
      const coldHandler = runHandler(
        createInteractionsHandler({
          client: coldClient,
          publicKey: publicHex,
          dedupe: yield* makeDedupe(),
        }),
      );

      // H1 still holds without the ledger: the stored interaction id is the
      // durable authority and the duplicate is acknowledged, not re-run.
      const replay = yield* coldHandler(signedRequest(body));
      expect(replay.status).toBe(200);
      expect(typeOf(yield* jsonOf(replay))).toBe(6);
      const afterReplay = yield* recordOf(store, session.id);
      expect(afterReplay.version).toBe(1);
      expect(afterReplay.lastInteractionId).toBe("interaction-cold-cache");

      // A genuinely new interaction on the same message still runs.
      const nextCustomId = findButtonCustomId(dataOf(firstPayload));
      const next = yield* coldHandler(signedRequest(pressBody("interaction-next", nextCustomId)));
      const nextPayload = yield* jsonOf(next);
      expect(typeOf(nextPayload)).toBe(7);
      expect(textOf(dataOf(nextPayload))).toBe("# Step: 2");
      const afterNext = yield* recordOf(store, session.id);
      expect(afterNext.version).toBe(2);
      expect(afterNext.lastInteractionId).toBe("interaction-next");

      yield* coldClient.closeRoots;
    }),
  );

  it.effect("answers a cross-message custom id and replays that answer", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore();
      const { session, customId } = yield* mountCounter(store);
      const client = makeClient(store);
      client.registerComponent(COMPONENT_KEY, Counter);
      const handler = runHandler(
        createInteractionsHandler({ client, publicKey: publicHex, dedupe: yield* makeDedupe() }),
      );

      // H3 refuses a custom id replayed onto another message.
      const foreignBody = pressBody("interaction-foreign", customId, "another-message");
      const foreign = yield* handler(signedRequest(foreignBody));
      const foreignPayload = yield* jsonOf(foreign);
      expect(foreign.status).toBe(200);
      expect(typeOf(foreignPayload)).toBe(6);

      const untouched = yield* recordOf(store, session.id);
      expect(untouched.version).toBe(0);
      expect(untouched.lastInteractionId).toBeUndefined();

      // The refusal is still a normal delivery: reliability captures it and
      // replays the same answer instead of re-entering the routing path.
      const replay = yield* handler(signedRequest(foreignBody));
      expect(yield* jsonOf(replay)).toEqual(foreignPayload);
      expect((yield* recordOf(store, session.id)).version).toBe(0);

      // The refusal did not poison the session for its own message.
      const own = yield* handler(signedRequest(pressBody("interaction-own", customId)));
      const ownPayload = yield* jsonOf(own);
      expect(typeOf(ownPayload)).toBe(7);
      expect(textOf(dataOf(ownPayload))).toBe("# Step: 1");
      expect((yield* recordOf(store, session.id)).lastInteractionId).toBe("interaction-own");

      yield* client.closeRoots;
    }),
  );

  it.effect("coalesces a concurrent duplicate instead of running it twice", () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      let handled = 0;
      const client = blockedClient(() => {
        handled += 1;
      }, release);
      const gate = yield* Reliability.makeGate({ concurrency: 8, capacity: 8 });
      const handler = runHandler(
        createInteractionsHandler({
          client,
          publicKey: publicHex,
          dedupe: yield* makeDedupe(),
          gate,
        }),
      );

      const body = commandBody("interaction-race");
      const first = yield* Effect.forkChild(handler(signedRequest(body)));
      for (let attempt = 0; attempt < 200 && handled === 0; attempt += 1) {
        yield* Effect.yieldNow;
      }
      expect(handled).toBe(1);

      const duplicate = yield* Effect.forkChild(handler(signedRequest(body)));
      for (let attempt = 0; attempt < 200 && (yield* gate.inFlight) < 2; attempt += 1) {
        yield* Effect.yieldNow;
      }
      expect(yield* gate.inFlight).toBe(2);

      yield* Deferred.succeed(release, undefined);
      const firstResponse = yield* Fiber.join(first);
      const duplicateResponse = yield* Fiber.join(duplicate);
      expect(firstResponse.status).toBe(200);
      expect(duplicateResponse.status).toBe(200);
      expect(yield* jsonOf(duplicateResponse)).toEqual(yield* jsonOf(firstResponse));
      expect(handled).toBe(1);
    }),
  );

  it.effect("does not cache a shed response, so a retry still runs", () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      let handled = 0;
      const client = blockedClient(() => {
        handled += 1;
      }, release);
      const gate = yield* Reliability.makeGate({ concurrency: 1, capacity: 1 });
      const handler = runHandler(
        createInteractionsHandler({
          client,
          publicKey: publicHex,
          dedupe: yield* makeDedupe(),
          gate,
        }),
      );

      const first = yield* Effect.forkChild(
        handler(signedRequest(commandBody("interaction-busy"))),
      );
      for (let attempt = 0; attempt < 200 && handled === 0; attempt += 1) {
        yield* Effect.yieldNow;
      }
      expect(handled).toBe(1);

      const shed = yield* handler(signedRequest(commandBody("interaction-shed")));
      expect(shed.status).toBe(429);
      expect(shed.headers.get("retry-after")).toBe("1");

      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(first)).status).toBe(200);

      // Admission runs outside dedupe, so the 429 was never stored under the
      // shed interaction id and the retry is real work.
      const retry = yield* handler(signedRequest(commandBody("interaction-shed")));
      expect(retry.status).toBe(200);
      expect(handled).toBe(2);
    }),
  );

  it.effect("refuses a replayed signature outside the freshness window before dedupe", () =>
    Effect.gen(function* () {
      let handled = 0;
      const client: InteractionsClientShape = {
        handleInteraction: () =>
          Effect.sync(() => {
            handled += 1;
          }),
        closeRoots: Effect.void,
        addRoot: () => {},
        removeInteractionListener: () => {},
      };
      const handler = runHandler(
        createInteractionsHandler({ client, publicKey: publicHex, dedupe: yield* makeDedupe() }),
      );

      const body = commandBody("interaction-freshness");
      expect((yield* handler(signedRequest(body))).status).toBe(200);
      expect(handled).toBe(1);

      // A captured request keeps a valid signature forever unless freshness is
      // checked. It is rejected even though its interaction id is in the ledger.
      const stale = yield* handler(signedRequestAt(body, nowSeconds() - 3_600));
      expect(stale.status).toBe(401);
      expect(handled).toBe(1);

      // A fresh redelivery still replays from the ledger.
      const replay = yield* handler(signedRequest(body));
      expect(replay.status).toBe(200);
      expect(handled).toBe(1);
    }),
  );
});
