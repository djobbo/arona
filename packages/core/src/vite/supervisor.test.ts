import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Duration, Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { createBotSupervisor } from "./supervisor";

const readPids = (file: string): ReadonlyArray<number> => {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map(Number);
  } catch {
    return [];
  }
};

const waitFor = (predicate: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (predicate()) return;
      yield* Effect.sleep(Duration.millis(10));
    }
    throw new Error("condition was not met");
  });

describe("createBotSupervisor", () => {
  it("restarts the bot against the latest build and stops it", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const directory = mkdtempSync(path.join(tmpdir(), "arona-supervisor-"));
        const log = path.join(directory, "pids.log");
        const script = path.join(directory, "bot.cjs");
        writeFileSync(
          script,
          `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");\nsetInterval(() => {}, 1000);\n`,
        );

        const supervisor = createBotSupervisor({ outputFile: script });

        yield* Effect.gen(function* () {
          supervisor.restart();
          yield* waitFor(() => readPids(log).length === 1);

          const first = readPids(log)[0];
          supervisor.restart();
          yield* waitFor(() => readPids(log).length === 2);

          expect(readPids(log)[1]).not.toBe(first);
        }).pipe(
          Effect.ensuring(
            supervisor.stop.pipe(
              Effect.andThen(
                Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
              ),
            ),
          ),
        );

        expect(supervisor.process).toBeNull();
      }),
    ));
});
