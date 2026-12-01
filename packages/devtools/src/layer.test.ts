import { BotHost } from "@arona/core";
import { DevToolsServer } from "@effect/ui-devtools/node";
import * as Watch from "@effect/ui-devtools/Watch";
import { Context, Effect, Layer, Schema } from "effect";
import { Component, Renderer, UiSchema } from "effect/ui";
import * as MessageLog from "effect/ui/MessageLog";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vite-plus/test";
import { layer } from "./layer.ts";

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

const freePort = Effect.promise(
  () =>
    new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => resolve(port));
      });
    }),
);

const until = (check: () => boolean) =>
  Effect.suspend(function loop(): Effect.Effect<void> {
    return check() ? Effect.void : Effect.andThen(Effect.sleep("10 millis"), Effect.suspend(loop));
  }).pipe(Effect.timeout("3 seconds"));

describe("Arona DevTools transport", () => {
  it("watch client sees a raw log frame", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const port = yield* freePort;
          yield* Layer.build(DevToolsServer.layer({ port, size: 100, keep: 0 }));
          const server = DevToolsServer.url({ port });
          const watch = yield* Watch.make({ server, size: 100 });
          const log = new WebSocket(`ws://127.0.0.1:${port}/log`);
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve, reject) => {
                log.onopen = () => resolve();
                log.onerror = () => reject(new Error("log socket failed"));
              }),
          );
          log.send(JSON.stringify({ _tag: "Hello", version: 1, host: "test" }));
          log.send(
            JSON.stringify({
              _tag: "SessionStarted",
              seq: 1,
              at: Date.now(),
              session: "raw-watch",
              app: "RawWatch",
            }),
          );
          yield* until(() =>
            watch.inspector.sessions().some((session) => session.app === "RawWatch"),
          );
          log.close();
          return watch.inspector.sessions().map((session) => session.app);
        }),
      ),
    );

    expect(result).toContain("RawWatch");
  });

  it("serves a bot mount to a watch client", async () => {
    const result = await Effect.runPromise(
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
          return {
            app: session?.app,
            entries: session?.entries().length ?? 0,
            model: root.model(),
          };
        }),
      ),
    );

    expect(result.app).toBe("Greeter");
    expect(result.entries).toBeGreaterThan(0);
    expect(result.model).toEqual({ name: "ab" });
  });
});
