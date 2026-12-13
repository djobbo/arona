import fs from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import { Duration, Effect, Fiber } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { runForeground } from "./process";

const pidFile = (): string => path.join(os.tmpdir(), `arona-child-${randomUUID()}`);

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const untilFile = (file: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100 && !fs.existsSync(file); attempt += 1) {
      yield* Effect.sleep(Duration.millis(20));
    }
  });

describe("runForeground", () => {
  it.live("kills the child process when the effect is interrupted", () =>
    Effect.gen(function* () {
      const file = pidFile();
      const script = `require("node:fs").writeFileSync(process.env.ARONA_PID_FILE, String(process.pid)); setInterval(() => {}, 1000)`;

      yield* Effect.acquireUseRelease(
        Effect.succeed(file),
        (pidPath) =>
          Effect.gen(function* () {
            const fiber = yield* Effect.forkChild(
              runForeground([process.execPath, "-e", script], {
                cwd: process.cwd(),
                env: { ARONA_PID_FILE: pidPath },
              }),
            );

            yield* untilFile(pidPath);
            const pid = Number(fs.readFileSync(pidPath, "utf8"));
            expect(isRunning(pid)).toBe(true);

            yield* Fiber.interrupt(fiber);
            yield* Effect.sleep(Duration.millis(200));
            expect(isRunning(pid)).toBe(false);
          }),
        () =>
          Effect.sync(() => {
            fs.rmSync(file, { force: true });
          }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
