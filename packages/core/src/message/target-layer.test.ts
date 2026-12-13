import { Context, Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { targetLayer, targetLayerFrom, type ClosableTarget } from "./target";

interface FakeTarget extends ClosableTarget {
  readonly name: string;
}

class FakeTargetService extends Context.Service<FakeTargetService, FakeTarget>()(
  "@arona/core/test/FakeTarget",
) {}

describe("targetLayer", () => {
  it.effect("closes the acquired target when the provided scope ends", () =>
    Effect.gen(function* () {
      const closed: Array<string> = [];
      const layer = targetLayer(
        FakeTargetService,
        Effect.sync(() => ({
          name: "acquired",
          close: () => {
            closed.push("acquired");
          },
        })),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const target = yield* FakeTargetService;
          expect(target.name).toBe("acquired");
          expect(closed).toEqual([]);
        }).pipe(Effect.provide(layer)),
      );

      expect(closed).toEqual(["acquired"]);
    }),
  );

  it.effect("leaves a caller-owned target open when the scope ends", () =>
    Effect.gen(function* () {
      const closed: Array<string> = [];
      const target: FakeTarget = {
        name: "direct",
        close: () => {
          closed.push("direct");
        },
      };

      yield* Effect.scoped(
        Effect.gen(function* () {
          const resolved = yield* FakeTargetService;
          expect(resolved).toBe(target);
        }).pipe(Effect.provide(targetLayerFrom(FakeTargetService, target))),
      );

      expect(closed).toEqual([]);
    }),
  );
});
