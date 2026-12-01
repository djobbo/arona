import { DevToolsServer } from "@effect/ui-devtools/node";
import * as Control from "@effect/ui-devtools/Control";
import { Effect, Layer, Match, Option, Schedule, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { freePort, json as decodeJson, openWebSocket, post, TestError } from "./testing.ts";

const [StateMessage, ReplyMessage] = Control.ToServer.members;
const [, , , , DispatchRequest] = Control.Request.members;
const UpdatedOutcome = Control.Outcome.members[0];
const TypedMessage = Schema.TaggedStruct("Typed", { value: Schema.String });

const RpcEnvelope = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.String),
});

describe("DevTools /rpc", () => {
  it("routes a dispatch to the control host and returns its reply", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const port = yield* freePort;
          yield* Layer.build(
            DevToolsServer.layer({
              port,
              dispatch: true,
              size: 100,
              keep: 0,
            }),
          );
          const server = DevToolsServer.url({ port });
          const control = yield* Effect.acquireRelease(
            openWebSocket(Control.socketUrl(server, "/control")),
            (socket) => Effect.sync(() => socket.close()),
          );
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

          const request = DispatchRequest.make({
            session: "session",
            instance: 0,
            messages: [TypedMessage.make({ value: "hello" })],
            within: 1_000,
          });
          const reply = yield* Effect.gen(function* () {
            const value = yield* post(server, request);
            const envelope = yield* decodeJson(RpcEnvelope, value);
            if (!envelope.ok) {
              return yield* new TestError({
                message: envelope.error ?? "The control host is not ready",
                cause: new Error("The control host is not ready"),
              });
            }
            return value;
          }).pipe(Effect.retry(Schedule.spaced("20 millis")), Effect.timeout("3 seconds"));

          expect(
            seen === undefined
              ? false
              : Match.value(seen).pipe(
                  Match.tags({ Dispatch: () => true }),
                  Match.orElse(() => false),
                ),
          ).toBe(true);
          expect(reply).toEqual({
            ok: true,
            value: {
              outcomes: [UpdatedOutcome.make({ seq: 7 })],
              paused: null,
            },
          });
        }),
      ),
    ));
});
