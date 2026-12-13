import { Effect, Path } from "effect";
import { NodePath } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { aronaBuildConfig } from "./config";

const path = Effect.runSync(Effect.service(Path.Path).pipe(Effect.provide(NodePath.layer)));

describe("aronaBuildConfig", () => {
  const entry = path.resolve("src/index.ts");

  it("builds a production node SSR bundle into dist", () => {
    const config = aronaBuildConfig({ entry, mode: "production" });

    expect(config.build?.ssr).toBe(entry);
    expect(config.build?.outDir).toBe(path.resolve("dist"));
    expect(config.build?.emptyOutDir).toBe(true);
    expect(config.build?.sourcemap).toBe(false);
    expect(config.build?.target).toBe("node22");
    expect(config.ssr?.target).toBe("node");
    const external = config.build?.rollupOptions?.external;
    expect(typeof external).toBe("function");
    if (typeof external === "function") {
      expect(external("@arona/core", undefined, false)).toBe(true);
      expect(external("@arona/store-cloudflare/migrations", undefined, false)).toBe(true);
      expect(external("effect", undefined, false)).toBe(false);
    }
    expect(config.build?.rollupOptions?.output).toMatchObject({
      entryFileNames: "index.js",
      format: "esm",
    });
    expect(config.define).toEqual({ "process.env.NODE_ENV": '"production"' });
  });

  it("writes development builds to node_modules/.arona with sourcemaps", () => {
    const config = aronaBuildConfig({ entry, mode: "development" });

    expect(config.build?.outDir).toBe(path.resolve("node_modules/.arona"));
    expect(config.build?.sourcemap).toBe(true);
    expect(config.define).toEqual({ "process.env.NODE_ENV": '"development"' });
  });

  it("honours an explicit outDir relative to the project root", () => {
    const root = path.resolve("tmp", "app");
    const config = aronaBuildConfig({
      entry: path.join(root, "src/index.ts"),
      mode: "production",
      root,
      outDir: path.resolve("tmp", "out"),
    });

    expect(config.build?.outDir).toBe(path.resolve("tmp", "out"));
  });
});
