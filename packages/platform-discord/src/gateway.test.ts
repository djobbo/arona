import * as Discord from "dfx/types";
import { Effect, Fiber, Layer, Option, Redacted, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "@effect/vitest";
import { GatewayService } from "./gateway";

class FakeWebSocket implements Socket.WebSocketLike {
  readyState = 0;
  readonly sent: Array<string> = [];
  readonly #listeners = new Map<string, Set<(event: Socket.WebSocketEvent) => void>>();

  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
  ): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
    if (type === "open") {
      this.readyState = 1;
      queueMicrotask(() => {
        listener({});
        this.#emit("message", {
          data: JSON.stringify({
            op: 10,
            d: { heartbeat_interval: 45_000 },
          }),
        });
      });
    }
  }

  removeEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
  ): void {
    this.#listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.readyState = 3;
    this.#emit("close", { code: 1000 });
  }

  /** Emits a raw gateway payload for tests that need a dispatch after READY. */
  emitDispatch(payload: unknown): void {
    this.#emit("message", { data: JSON.stringify(payload) });
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (typeof data !== "string") return;
    this.sent.push(data);
    const payload = JSON.parse(data) as { op: number };
    if (payload.op === 2) {
      this.#emit("message", {
        data: JSON.stringify({
          op: 0,
          s: 1,
          t: "READY",
          d: {
            v: 10,
            user: { id: "bot", username: "arona" },
            session_id: "session",
            resume_gateway_url: "wss://gateway.test",
            guilds: [],
          },
        }),
      });
    }
    if (payload.op === 1) {
      this.#emit("message", { data: JSON.stringify({ op: 11 }) });
    }
  }

  #emit(type: string, event: Socket.WebSocketEvent): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

const gatewayApi: HttpClient.HttpClient = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(
        JSON.stringify({
          url: "wss://gateway.test",
          shards: 1,
          session_start_limit: {
            total: 1000,
            remaining: 1000,
            reset_after: 0,
            max_concurrency: 1,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ),
  ),
);

const gatewayLayer = (socket: FakeWebSocket) =>
  GatewayService.layer({
    token: Redacted.make("token"),
    intents: 0,
    apiBase: "http://discord.test",
  }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, gatewayApi)),
    Layer.provide(Layer.succeed(Socket.WebSocketConstructor, () => socket)),
  );

describe("GatewayService", () => {
  it.live("resolves READY and forwards dispatches from dfx", () => {
    const socket = new FakeWebSocket();

    return Effect.gen(function* () {
      const gateway = yield* GatewayService;
      const ready = yield* gateway.ready;
      expect(ready.session_id).toBe("session");
      expect(socket.sent.some((frame) => (JSON.parse(frame) as { op: number }).op === 2)).toBe(
        true,
      );
    }).pipe(Effect.provide(gatewayLayer(socket)), Effect.timeout("3 seconds"));
  });

  it.live("forwards dfx's typed dispatch union", () => {
    const socket = new FakeWebSocket();

    return Effect.gen(function* () {
      const gateway = yield* GatewayService;
      yield* gateway.ready;
      const first = yield* gateway.events.pipe(Stream.take(1), Stream.runHead, Effect.forkChild);
      yield* Effect.yieldNow;
      socket.emitDispatch({
        op: Discord.GatewayOpcodes.Dispatch,
        s: 2,
        t: Discord.GatewayDispatchEvents.MessageCreate,
        d: {
          id: "message-1",
          channel_id: "channel-1",
          content: "hello",
          author: { id: "user-1", username: "arona" },
        },
      });
      const event = yield* Fiber.join(first);
      expect(Option.getOrUndefined(event)?.t).toBe(Discord.GatewayDispatchEvents.MessageCreate);
    }).pipe(Effect.provide(gatewayLayer(socket)), Effect.timeout("3 seconds"));
  });
});
