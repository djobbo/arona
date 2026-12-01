import { BotHost } from "@arona/core";
import { DevToolsServer } from "@effect/ui-devtools/node";
import * as Watch from "@effect/ui-devtools/Watch";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { Component, Renderer, UiSchema } from "effect/ui";
import * as MessageLog from "effect/ui/MessageLog";
import { describe, expect, it } from "vite-plus/test";
import { layer } from "./layer.ts";
import { freePort, openWebSocket, until } from "./testing.ts";

const GreeterMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
});

const Greeter = Component.define({
  name: "Greeter",
  model: Schema.Struct({ name: Schema.String }),
  message: GreeterMessage,
}).make({
  init: () => ({ name: "ab" }),
  update: {
    Typed: ($, { value }) => $.evolve({ name: value }),
  },
  view: (h, model) => h.el("div").children(model.name),
});

describe("Arona DevTools transport", () => {
  it("watch client sees a raw log frame", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const port = yield* freePort;
          yield* Layer.build(DevToolsServer.layer({ port, size: 100, keep: 0 }));
          const server = DevToolsServer.url({ port });
          const watch = yield* Watch.make({ server, size: 100 });
          const log = yield* openWebSocket(`ws://127.0.0.1:${port}/log`);
          const at = yield* Clock.currentTimeMillis;
          log.send(JSON.stringify({ _tag: "Hello", version: 1, host: "test" }));
          log.send(
            JSON.stringify({
              _tag: "SessionStarted",
              seq: 1,
              at,
              session: "raw-watch",
              app: "RawWatch",
            }),
          );
          yield* until(() =>
            watch.inspector.sessions().some((session) => session.app === "RawWatch"),
          );
          log.close();
          expect(watch.inspector.sessions().map((session) => session.app)).toContain("RawWatch");
        }),
      ),
    ));

  it("serves a bot mount to a watch client", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const port = yield* freePort;
          yield* Layer.build(DevToolsServer.layer({ port, size: 100, keep: 0 }));
          const server = DevToolsServer.url({ port });
          const watch = yield* Watch.make({ server, size: 100 });
          const logs = yield* Layer.build(layer({ server }));
          const messageLog = Context.get(logs, MessageLog.MessageLog);
          const host = new BotHost({ name: "test" });
          const root = yield* Renderer.mount(Greeter, {}, host.container).pipe(
            Effect.provide(Renderer.layer(host)),
            Effect.provideService(MessageLog.MessageLog, messageLog),
          );
          yield* until(() =>
            watch.inspector
              .sessions()
              .some((session) => session.app === "Greeter" && session.entries().length > 0),
          );
          const session = watch.inspector.sessions().find((known) => known.app === "Greeter");
          expect(session?.app).toBe("Greeter");
          expect(session?.entries().length ?? 0).toBeGreaterThan(0);
          expect(root.model()).toEqual({ name: "ab" });
        }),
      ),
    ));
});
