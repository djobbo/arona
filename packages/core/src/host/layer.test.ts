import { Context, Effect } from "effect";
import { Renderer } from "effect/ui";
import { describe, expect, it } from "@effect/vitest";
import { BotHost } from "./index";
import { hostLayer, hostLayerFrom } from "./layer";

interface FakeTarget {
  readonly name: string;
}

class FakeTargetService extends Context.Service<FakeTargetService, FakeTarget>()(
  "@arona/core/test/HostTarget",
) {}

class FakeHostService extends Context.Service<FakeHostService, BotHost>()(
  "@arona/core/test/Host",
) {}

const host = new BotHost({ name: "test", prefix: "p" });

describe("host layers", () => {
  it.effect("binds the renderer to the host built from the target", () =>
    Effect.gen(function* () {
      const services = yield* Effect.gen(function* () {
        const resolved = yield* FakeHostService;
        const renderer = yield* Renderer.Renderer;
        return { resolved, renderer };
      }).pipe(
        Effect.provide(
          hostLayer({
            hostTag: FakeHostService,
            targetTag: FakeTargetService,
            create: (_target, _hostOptions: void) => host,
            hostOptions: undefined,
          }),
        ),
        Effect.provideService(FakeTargetService, { name: "target" }),
      );

      expect(services.renderer.host).toBe(services.resolved);
    }),
  );

  it.effect("binds the renderer to a host the caller already owns", () =>
    Effect.gen(function* () {
      const services = yield* Effect.gen(function* () {
        const resolved = yield* FakeHostService;
        const renderer = yield* Renderer.Renderer;
        return { resolved, renderer };
      }).pipe(Effect.provide(hostLayerFrom(FakeHostService, host)));

      expect(services.resolved).toBe(host);
      expect(services.renderer.host).toBe(host);
    }),
  );
});
