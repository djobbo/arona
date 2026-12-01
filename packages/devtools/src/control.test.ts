import { BotHost, mountBotMessage } from "@arona/core";
import * as Control from "@effect/ui-devtools/Control";
import { DevToolsServer } from "@effect/ui-devtools/node";
import * as Presentation from "@effect/ui-devtools/Presentation";
import * as Watch from "@effect/ui-devtools/Watch";
import { Effect, Layer, Match, Schedule, Schema } from "effect";
import { Component, Renderer, UiSchema } from "effect/ui";
import { describe, expect, it } from "vite-plus/test";
import { layer } from "./layer.ts";
import { freePort, json as decodeJson, post, TestError, until } from "./testing.ts";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

const [ShowRequest, ResumeRequest, , MessageSchemaRequest, DispatchRequest] =
  Control.Request.members;

const RpcEnvelope = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.String),
});

const Counter = Component.define({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: Message,
}).make({
  init: () => ({ count: 0 }),
  update: {
    Clicked: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    h.el("button").on("click", Message.Clicked()).children(`count ${model.count}`),
});

describe("Arona DevTools control", () => {
  it("dispatches to a mounted message root through /rpc", () =>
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
          const logs = yield* Layer.build(layer({ server }));
          const watch = yield* Watch.make({ server, size: 100 });
          const host = new BotHost({
            name: "test",
            interactiveTags: new Set(["button"]),
          });
          const target = {
            ready: Effect.succeed("message"),
            run: Effect.never,
            queue: () => {},
            fail: () => {},
            close: () => {},
          } as const;
          let painted: ((path: string) => Renderer.Recorded | undefined) | undefined;
          yield* Effect.acquireRelease(
            mountBotMessage({
              component: Counter,
              props: {},
              host,
              target,
              container: host.container,
              layer: Renderer.layer(host),
              onInteraction: () => Effect.void,
              renderOptions: {},
              paint: (state) =>
                Effect.sync(() => {
                  painted = state;
                  return { fellBack: [], fallbacks: [], skipped: [] };
                }),
            }).pipe(Effect.provideContext(logs)),
            ({ root }) => root.close,
          );

          const request = (body: Control.Request) =>
            post(server, body).pipe(
              Effect.flatMap((value) => decodeJson(RpcEnvelope, value)),
              Effect.filterOrFail(
                (envelope) => envelope.ok,
                (envelope) =>
                  new TestError({
                    message: envelope.error ?? "The control host is not ready",
                    cause: new Error("The control host is not ready"),
                  }),
              ),
              Effect.retry(Schedule.spaced("20 millis")),
              Effect.timeout("3 seconds"),
            );

          yield* until(() =>
            watch.inspector.sessions().some((session) => session.app === "Counter"),
          );
          const session = watch.inspector.sessions().find((known) => known.app === "Counter");
          if (session === undefined) return yield* Effect.die("missing session");

          const dispatched = yield* request(
            DispatchRequest.make({
              session: session.id,
              instance: 0,
              messages: [Message.Clicked()],
              within: 1_000,
            }),
          );
          yield* until(() =>
            session.entries().some((entry) =>
              Match.value(entry).pipe(
                Match.tags({
                  Update: (update) => Presentation.tagOf(update.message) === "Clicked",
                }),
                Match.orElse(() => false),
              ),
            ),
          );
          const shown = yield* request(ShowRequest.make({ session: session.id, seq: 2 }));
          const resumed = yield* request(ResumeRequest.make({ session: session.id }));
          const schema = yield* request(
            MessageSchemaRequest.make({ session: session.id, instance: 0 }),
          );

          expect(dispatched.value).toMatchObject({
            outcomes: [{ _tag: "Updated" }],
            paused: null,
          });
          expect(shown.value).toMatchObject({
            fellBack: [],
            fallbacks: [],
            skipped: [],
          });
          expect(resumed.value).toBeNull();
          expect(schema.value).toMatchObject({
            examples: [{ tag: "Clicked", message: Message.Clicked() }],
          });
          expect(painted?.("/Counter")).toMatchObject({ model: { count: 0 } });
        }),
      ),
    ));
});
