import fs from "fs";
import os from "os";
import path from "path";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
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
  it("runs alchemy dev for a Worker project", async () => {
    const root = withBinary("alchemy");
    const argv = await Effect.runPromise(
      devArgv(root, true).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(argv[0]?.endsWith(path.join(".bin", "alchemy"))).toBe(true);
    expect(argv[1]).toBe("dev");
  });

  it("runs the watch build for a Vite project", async () => {
    const root = withBinary("vp");
    const argv = await Effect.runPromise(
      devArgv(root, false).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(argv.slice(1)).toEqual(["build", "--watch", "--mode", "development"]);
  });

  it("explains how to fix a missing runner", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arona-dev-"));
    roots.push(root);
    const originalPath = process.env["PATH"];
    process.env["PATH"] = "";
    try {
      const exit = await Effect.runPromiseExit(
        devArgv(root, false).pipe(Effect.provide(NodeServices.layer)),
      );
      expect(exit._tag).toBe("Failure");
    } finally {
      process.env["PATH"] = originalPath;
    }
  });
});
