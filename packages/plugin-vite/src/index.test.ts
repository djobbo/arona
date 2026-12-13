import path from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { plugin } from "./index";

describe("plugin", () => {
  it("declares an arona build plugin", () => {
    const subject = plugin({ entry: "./src/index.ts" });

    expect(subject.name).toBe("arona");
    expect(subject.apply).toBe("build");
  });

  it("derives the SSR build config from the Vite root", () => {
    const subject = plugin({ entry: "./src/index.ts" });
    const root = path.resolve("tmp", "plugin-vite-app");

    expect(
      subject.config(
        { root },
        { command: "build", mode: "production", isSsrBuild: true, isPreview: false },
      ),
    ).toMatchObject({
      build: {
        ssr: path.resolve(root, "src/index.ts"),
        outDir: path.resolve(root, "dist"),
      },
    });
  });
});
