import { BotHost, mountBotMessage } from "@arona/core";
import * as Control from "@effect/ui-devtools/Control";
import { DevToolsServer } from "@effect/ui-devtools/node";
import * as Presentation from "@effect/ui-devtools/Presentation";
import * as Watch from "@effect/ui-devtools/Watch";
import { Effect, Layer, Match, Schema } from "effect";
import { Component, Renderer, UiSchema } from "effect/ui";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vite-plus/test";
import { layer } from "./layer.ts";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

const [ShowRequest, ResumeRequest, , MessageSchemaRequest, DispatchRequest] =
  Control.Request.members;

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

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

const until = (check: () => boolean) =>
  Effect.suspend(function loop(): Effect.Effect<void> {
    return check() ? Effect.void : Effect.andThen(Effect.sleep("10 millis"), Effect.suspend(loop));
  }).pipe(Effect.timeout("3 seconds"));

describe("Arona DevTools control", () => {
  it("dispatches to a mounted message root through /rpc", async () => {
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
          };
          let painted: ((path: string) => Renderer.Recorded | undefined) | undefined;
          const mounted = yield* mountBotMessage({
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
          }).pipe(Effect.provideContext(logs));
          yield* until(() =>
            watch.inspector.sessions().some((session) => session.app === "Counter"),
          );
          const session = watch.inspector.sessions().find((known) => known.app === "Counter");
          if (session === undefined) throw new Error("missing session");
          yield* Effect.sleep("100 millis");
          const response = yield* Effect.tryPromise(() =>
            fetch(server + "/rpc", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(
                DispatchRequest.make({
                  session: session.id,
                  instance: 0,
                  messages: [Message.Clicked()],
                  within: 1_000,
                }),
              ),
            }),
          );
          const json = yield* Effect.tryPromise(() => response.json() as Promise<unknown>);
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
          const showResponse = yield* Effect.tryPromise(() =>
            fetch(server + "/rpc", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(ShowRequest.make({ session: session.id, seq: 2 })),
            }),
          );
          const show = yield* Effect.tryPromise(() => showResponse.json() as Promise<unknown>);
          const resumeResponse = yield* Effect.tryPromise(() =>
            fetch(server + "/rpc", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(ResumeRequest.make({ session: session.id })),
            }),
          );
          const resume = yield* Effect.tryPromise(() => resumeResponse.json() as Promise<unknown>);
          const schemaResponse = yield* Effect.tryPromise(() =>
            fetch(server + "/rpc", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(MessageSchemaRequest.make({ session: session.id, instance: 0 })),
            }),
          );
          const schema = yield* Effect.tryPromise(() => schemaResponse.json() as Promise<unknown>);
          yield* mounted.root.close;
          return { json, show, resume, schema, painted };
        }),
      ),
    );

    expect(result.json).toMatchObject({
      ok: true,
      value: {
        outcomes: [{ _tag: "Updated" }],
        paused: null,
      },
    });
    expect(result.show).toMatchObject({
      ok: true,
      value: {
        fellBack: [],
        fallbacks: [],
        skipped: [],
      },
    });
    expect(result.resume).toEqual({ ok: true, value: null });
    expect(result.schema).toMatchObject({
      ok: true,
      value: {
        examples: [{ tag: "Clicked", message: Message.Clicked() }],
      },
    });
    expect(result.painted?.("/Counter")).toMatchObject({ model: { count: 0 } });
  });
});
