import fs from "fs";
import os from "os";
import path from "path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { afterEach, describe, expect, it } from "@effect/vitest";
import { devArgv } from "./dev";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const withBinary = (name: string): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arona-dev-"));
  roots.push(root);
  const bin = path.join(root, "node_modules", ".bin");
  fs.mkdirSync(bin, { recursive: true });
  const file = path.join(bin, name);
  fs.writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return root;
};

describe("devArgv", () => {
  it.effect("runs alchemy dev for a Worker project", () =>
    Effect.gen(function* () {
      const root = withBinary("alchemy");
      const argv = yield* devArgv(root, true);
      expect(argv[0]?.endsWith(path.join(".bin", "alchemy"))).toBe(true);
      expect(argv[1]).toBe("dev");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("runs the watch build for a Vite project", () =>
    Effect.gen(function* () {
      const root = withBinary("vp");
      const argv = yield* devArgv(root, false);
      expect(argv.slice(1)).toEqual(["build", "--watch", "--mode", "development"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("explains how to fix a missing runner", () =>
    Effect.gen(function* () {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "arona-dev-"));
      roots.push(root);
      const originalPath = process.env["PATH"];
      process.env["PATH"] = "";
      try {
        const exit = yield* Effect.exit(devArgv(root, false));
        expect(Exit.isFailure(exit)).toBe(true);
      } finally {
        process.env["PATH"] = originalPath;
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
