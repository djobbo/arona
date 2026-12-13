import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Duration, Effect, FileSystem, Layer, Path } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { createBotSupervisor } from "./supervisor";

const layer = Layer.merge(NodeFileSystem.layer, NodePath.layer);

const readPids = (
  file: string,
): Effect.Effect<ReadonlyArray<number>, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const content = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    return content
      .split("\n")
      .filter((line) => line.length > 0)
      .map(Number);
  });

const waitFor = <R>(predicate: Effect.Effect<boolean, never, R>): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (yield* predicate) return;
      yield* Effect.sleep(Duration.millis(10));
    }
    throw new Error("condition was not met");
  });

describe("createBotSupervisor", () => {
  it.live("restarts the bot against the latest build and stops it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectory({ prefix: "arona-supervisor-" });
      const log = path.join(directory, "pids.log");
      const script = path.join(directory, "bot.cjs");
      yield* fs.writeFileString(
        script,
        `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");\nsetInterval(() => {}, 1000);\n`,
      );

      const supervisor = createBotSupervisor({ outputFile: script });

      yield* Effect.gen(function* () {
        supervisor.restart();
        yield* waitFor(readPids(log).pipe(Effect.map((pids) => pids.length === 1)));

        const first = (yield* readPids(log))[0];
        supervisor.restart();
        yield* waitFor(readPids(log).pipe(Effect.map((pids) => pids.length === 2)));

        expect((yield* readPids(log))[1]).not.toBe(first);
      }).pipe(
        Effect.ensuring(
          supervisor.stop.pipe(
            Effect.andThen(
              fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
            ),
          ),
        ),
      );

      expect(supervisor.process).toBeNull();
    }).pipe(Effect.provide(layer)),
  );
});
