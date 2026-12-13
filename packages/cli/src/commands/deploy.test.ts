import { describe, expect, it } from "vite-plus/test";
import type { ProjectInfo } from "../project";
import { detectDeployTarget } from "./deploy";

const project = (patch: Partial<ProjectInfo>): ProjectInfo => ({
  root: "/tmp/my-bot",
  manifest: { name: "my-bot" },
  manifestPath: "/tmp/my-bot/package.json",
  manager: {
    name: "pnpm",
    install: "pnpm install",
    installArgv: ["pnpm", "install"],
    run: (script, args = []) => ["pnpm", "run", script, "--", ...args],
    exec: (binary, args = []) => ["pnpm", "exec", binary, ...args],
  },
  platform: "discord",
  hasViteConfig: true,
  hasAlchemyConfig: false,
  hasWranglerConfig: false,
  envExampleKeys: [],
  ...patch,
});

describe("detectDeployTarget", () => {
  it("prefers the documented Alchemy path", () => {
    expect(detectDeployTarget(project({ hasAlchemyConfig: true }))).toEqual({
      kind: "alchemy",
      binary: "alchemy",
    });
  });

  it("falls back to Wrangler", () => {
    expect(detectDeployTarget(project({ hasWranglerConfig: true }))).toEqual({
      kind: "wrangler",
      binary: "wrangler",
    });
  });

  it("uses a project deploy script", () => {
    expect(
      detectDeployTarget(
        project({ manifest: { name: "my-bot", scripts: { deploy: "alchemy deploy" } } }),
      ),
    ).toEqual({ kind: "script", script: "deploy" });
  });

  it("does not recursively invoke arona deploy", () => {
    expect(
      detectDeployTarget(
        project({ manifest: { name: "my-bot", scripts: { deploy: "arona deploy" } } }),
      ),
    ).toBeUndefined();
  });

  it("reports no target when nothing is configured", () => {
    expect(detectDeployTarget(project({}))).toBeUndefined();
  });
});
