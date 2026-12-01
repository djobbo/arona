import { DevToolsServer } from "@effect/ui-devtools/node";
import * as Control from "@effect/ui-devtools/Control";
import { Effect, Layer, Match, Option, Schema } from "effect";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vite-plus/test";

const [StateMessage, ReplyMessage] = Control.ToServer.members;
const [, , , , DispatchRequest] = Control.Request.members;
const UpdatedOutcome = Control.Outcome.members[0];
const TypedMessage = Schema.TaggedStruct("Typed", { value: Schema.String });

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

const open = (url: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error("WebSocket failed"));
  });

describe("DevTools /rpc", () => {
  it("routes a dispatch to the control host and returns its reply", async () => {
    const port = await freePort();
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DevToolsServer.layer({
              port,
              dispatch: true,
              size: 100,
              keep: 0,
            }),
          );
          const server = DevToolsServer.url({ port });
          const control = yield* Effect.promise(() => open(Control.socketUrl(server, "/control")));
          let seen: Control.Request | undefined;
          control.onmessage = (event) => {
            const decoded = Control.decodeToPage(String(event.data));
            if (Option.isNone(decoded)) return;
            seen = decoded.value.request;
            control.send(
              Control.encodeToServer(
                ReplyMessage.make({
                  id: decoded.value.id,
                  ok: true,
                  value: {
                    outcomes: [UpdatedOutcome.make({ seq: 7 })],
                    paused: null,
                  },
                }),
              ),
            );
          };
          control.send(
            Control.encodeToServer(
              StateMessage.make({
                sessions: ["session"],
                paused: null,
                notRecording: [],
                picks: [],
              }),
            ),
          );
          yield* Effect.sleep("100 millis");
          const response = yield* Effect.tryPromise(() =>
            fetch(server + "/rpc", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(
                DispatchRequest.make({
                  session: "session",
                  instance: 0,
                  messages: [TypedMessage.make({ value: "hello" })],
                  within: 1_000,
                }),
              ),
            }),
          );
          const json = yield* Effect.tryPromise(() => response.json() as Promise<unknown>);
          control.close();
          return { seen, json };
        }),
      ),
    );

    expect(
      result.seen === undefined
        ? false
        : Match.value(result.seen).pipe(
            Match.tags({ Dispatch: () => true }),
            Match.orElse(() => false),
          ),
    ).toBe(true);
    expect(result.json).toEqual({
      ok: true,
      value: {
        outcomes: [UpdatedOutcome.make({ seq: 7 })],
        paused: null,
      },
    });
  });
});
