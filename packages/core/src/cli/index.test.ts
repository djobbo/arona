import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { run } from "./index";

const provideNode = <A, E>(effect: Effect.Effect<A, E, import("effect/cli").Command.Environment>) =>
  effect.pipe(Effect.provide(NodeServices.layer));

describe("arona CLI", () => {
  it("runs the build command with the resolved entry", () =>
    Effect.runPromise(
      provideNode(
        Effect.gen(function* () {
          const build = vi.fn(() => Effect.void);
          const exit = yield* Effect.exit(run(["build", "src/index.ts"], { build }));
          expect(Exit.isSuccess(exit)).toBe(true);
          expect(build).toHaveBeenCalledWith(path.resolve(process.cwd(), "src/index.ts"));
        }),
      ),
    ));

  it("runs the dev command with the resolved entry", () =>
    Effect.runPromise(
      provideNode(
        Effect.gen(function* () {
          const dev = vi.fn(() =>
            Effect.succeed({
              process: null,
              stop: Effect.void,
              wait: Effect.never,
            }),
          );
          const exit = yield* Effect.exit(run(["dev", "src/index.ts"], { dev }));
          expect(Exit.isSuccess(exit)).toBe(true);
          expect(dev).toHaveBeenCalledWith(path.resolve(process.cwd(), "src/index.ts"));
        }),
      ),
    ));

  it("fails for an unknown command", () =>
    Effect.runPromise(
      provideNode(
        Effect.gen(function* () {
          const exit = yield* Effect.exit(run(["wat"], {}));
          expect(Exit.isFailure(exit)).toBe(true);
        }),
      ),
    ));

  it("shows help when no command is provided", () =>
    Effect.runPromise(
      provideNode(
        Effect.gen(function* () {
          const exit = yield* Effect.exit(run([], {}));
          expect(Exit.isFailure(exit)).toBe(true);
        }),
      ),
    ));
});
