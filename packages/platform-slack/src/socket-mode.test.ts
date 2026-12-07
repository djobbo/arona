import { createServer } from "node:http";
import { Duration, Effect, Fiber, Layer, Option, Redacted, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "vite-plus/test";
import { SocketModeClient } from "./socket-mode";
import { FakeSlackWebSocket, makeFakeWebSocketConstructor } from "./testing";

const withConnectionsServer = async (run: (baseUrl: string) => Promise<void>): Promise<void> => {
  const server = createServer((request, response) => {
    if (request.url === "/apps.connections.open") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, url: "wss://fake.slack.test/link" }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No test port");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }
};

const waitFor = (predicate: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (predicate()) return;
      yield* Effect.sleep(Duration.millis(5));
    }
    return yield* Effect.die("condition was not met");
  });

const clientLayer = (
  baseUrl: string,
  socketLayer: Layer.Layer<Socket.WebSocketConstructor>,
  readyTimeout = Duration.seconds(5),
) =>
  SocketModeClient.layer({
    appToken: Redacted.make("xapp-test"),
    baseUrl,
    timeout: Duration.seconds(5),
    readyTimeout,
  }).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(socketLayer));

describe("SocketModeClient", () => {
  it("acknowledges events and publishes them", async () => {
    await withConnectionsServer(async (baseUrl) => {
      const fake = makeFakeWebSocketConstructor();
      const program = Effect.gen(function* () {
        const client = yield* SocketModeClient;
        const received = yield* Effect.forkChild(
          client.events.pipe(Stream.take(1), Stream.runHead),
        );
        yield* client.start;
        const socket = fake.sockets[0];
        expect(socket).toBeDefined();
        socket?.serverMessage({
          type: "events_api",
          envelope_id: "env-event",
          payload: {
            type: "event_callback",
            event: { type: "message", channel: "C1", ts: "1.2", text: "hi" },
          },
        });
        const head = yield* Fiber.join(received);
        expect(Option.getOrUndefined(head)?.type).toBe("message");
        expect(socket?.sent.some((frame) => frame.includes("env-event"))).toBe(true);
      });

      await Effect.runPromise(program.pipe(Effect.provide(clientLayer(baseUrl, fake.layer))));
    });
  });

  it("publishes a block action and acknowledges it through the payload", async () => {
    await withConnectionsServer(async (baseUrl) => {
      const fake = makeFakeWebSocketConstructor();
      const program = Effect.gen(function* () {
        const client = yield* SocketModeClient;
        const received = yield* Effect.forkChild(
          client.interactions.pipe(Stream.take(1), Stream.runHead),
        );
        yield* client.start;
        const socket = fake.sockets[0];
        socket?.serverMessage({
          type: "interactive",
          envelope_id: "env-action",
          payload: {
            type: "block_actions",
            actions: [{ type: "button", action_id: "increment" }],
            user: { id: "U1", username: "tester" },
          },
        });
        const payload = Option.getOrUndefined(yield* Fiber.join(received));
        expect(payload?.action.action_id).toBe("increment");
        if (payload !== undefined) yield* payload.ack;
        expect(socket?.sent.some((frame) => frame.includes("env-action"))).toBe(true);
      });

      await Effect.runPromise(program.pipe(Effect.provide(clientLayer(baseUrl, fake.layer))));
    });
  });

  it("ignores a non-array actions field instead of dying", async () => {
    await withConnectionsServer(async (baseUrl) => {
      const fake = makeFakeWebSocketConstructor();
      const program = Effect.gen(function* () {
        const client = yield* SocketModeClient;
        const received = yield* Effect.forkChild(
          client.interactions.pipe(Stream.take(1), Stream.runHead),
        );
        yield* client.start;
        const socket = fake.sockets[0];
        socket?.serverMessage({
          type: "interactive",
          envelope_id: "env-bad",
          payload: {
            type: "block_actions",
            actions: "not-an-array",
            user: { id: "U1", username: "tester" },
          },
        });
        socket?.serverMessage({
          type: "interactive",
          envelope_id: "env-good",
          payload: {
            type: "block_actions",
            actions: [{ type: "button", action_id: "increment" }],
            user: { id: "U1", username: "tester" },
          },
        });
        const payload = Option.getOrUndefined(yield* Fiber.join(received));
        expect(payload?.action.action_id).toBe("increment");
        expect(socket?.sent.some((frame) => frame.includes("env-bad"))).toBe(true);
      });

      await Effect.runPromise(program.pipe(Effect.provide(clientLayer(baseUrl, fake.layer))));
    });
  });

  it("stops after a ready timeout and can start again", async () => {
    await withConnectionsServer(async (baseUrl) => {
      let autoHello = false;
      const sockets: Array<FakeSlackWebSocket> = [];
      const socketLayer = Layer.succeed(
        Socket.WebSocketConstructor,
        (url: string): FakeSlackWebSocket => {
          const socket = new FakeSlackWebSocket(url, { autoHello });
          sockets.push(socket);
          return socket;
        },
      );

      const program = Effect.gen(function* () {
        const client = yield* SocketModeClient;
        const error = yield* Effect.flip(client.start);
        expect(error.code).toBe("slack/socket-ready");

        autoHello = true;
        yield* client.start;
        expect(sockets.length).toBe(2);
        expect(sockets[1]?.readyState).toBe(1);
      });

      await Effect.runPromise(
        program.pipe(Effect.provide(clientLayer(baseUrl, socketLayer, Duration.millis(20)))),
      );
    });
  });

  it("ends event subscribers when stopped", async () => {
    await withConnectionsServer(async (baseUrl) => {
      const fake = makeFakeWebSocketConstructor();
      const program = Effect.gen(function* () {
        const client = yield* SocketModeClient;
        yield* client.start;
        const waiting = yield* Effect.forkChild(client.events.pipe(Stream.runHead));
        yield* Effect.sleep(Duration.millis(10));
        yield* client.stop;
        const result = yield* Effect.timeoutOption(
          Fiber.join(waiting).pipe(Effect.exit),
          Duration.seconds(1),
        );
        expect(Option.isSome(result)).toBe(true);
      });

      await Effect.runPromise(program.pipe(Effect.provide(clientLayer(baseUrl, fake.layer))));
    });
  });

  it("keeps the old socket live while a refresh replacement opens", async () => {
    await withConnectionsServer(async (baseUrl) => {
      const fake = makeFakeWebSocketConstructor();
      const program = Effect.gen(function* () {
        const client = yield* SocketModeClient;
        const received = yield* Effect.forkChild(
          client.events.pipe(Stream.take(1), Stream.runHead),
        );
        yield* client.start;
        const first = fake.sockets[0];
        expect(first).toBeDefined();
        first?.serverMessage({ type: "disconnect", reason: "refresh_requested" });
        yield* waitFor(() => fake.sockets.length === 2);
        expect(first?.readyState).toBe(1);

        first?.serverMessage({
          type: "events_api",
          envelope_id: "env-old",
          payload: {
            type: "event_callback",
            event: { type: "message", channel: "C1", ts: "1.2", text: "old socket" },
          },
        });
        const head = yield* Fiber.join(received);
        expect(Option.getOrUndefined(head)?.type).toBe("message");
        expect(first?.sent.some((frame) => frame.includes("env-old"))).toBe(true);
      });

      await Effect.runPromise(program.pipe(Effect.provide(clientLayer(baseUrl, fake.layer))));
    });
  });
});
