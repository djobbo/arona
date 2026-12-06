import fs from "fs";
import os from "os";
import path from "path";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { listTemplates, scaffold, validProjectName } from "./create";

const roots: string[] = [];
const run = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> => Effect.runPromise(effect);

const makeRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arona-create-"));
  roots.push(root);
  const template = path.join(root, "templates", "default");
  fs.mkdirSync(template, { recursive: true });
  fs.writeFileSync(
    path.join(template, "package.json"),
    JSON.stringify({
      name: "@arona-ex/default",
      description: "Default bot",
      type: "module",
      scripts: { dev: "vp build --watch --mode development" },
      custom: { keep: true },
    }),
  );
  fs.writeFileSync(
    path.join(template, "README.md"),
    "# {{projectName}}\n\n{{installCommand}}\n\n{{devCommand}}\n",
  );
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("validProjectName", () => {
  it("rejects paths, spaces and dot directories", () => {
    expect(validProjectName("my-bot")).toBe(true);
    expect(validProjectName("../escape")).toBe(false);
    expect(validProjectName("my bot")).toBe(false);
    expect(validProjectName(".")).toBe(false);
  });
});

describe("listTemplates", () => {
  it("reads template names and descriptions", async () => {
    const root = makeRoot();
    const templates = await run(
      listTemplates(path.join(root, "templates")).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(templates).toEqual([{ name: "default", description: "Default bot" }]);
  });
});

describe("scaffold", () => {
  it("copies a template and rewrites its name and README", async () => {
    const root = makeRoot();
    const target = path.join(root, "my-bot");

    await run(
      scaffold({
        target,
        template: "default",
        templatesDirectory: path.join(root, "templates"),
        packageManager: "pnpm",
        install: false,
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    expect(JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).name).toBe(
      "my-bot",
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")) as {
      type?: string;
      description?: string;
      custom?: { keep?: boolean };
    };
    expect(manifest.type).toBe("module");
    expect(manifest.description).toBe("Default bot");
    expect(manifest.custom).toEqual({ keep: true });
    const readme = fs.readFileSync(path.join(target, "README.md"), "utf8");
    expect(readme).toContain("# my-bot");
    expect(readme).toContain("pnpm install");
    expect(readme).toContain("pnpm dev");
    expect(readme).not.toContain("{{");
  });

  it("fails instead of overwriting an existing directory", async () => {
    const root = makeRoot();
    const target = path.join(root, "exists");
    fs.mkdirSync(target);

    const exit = await Effect.runPromiseExit(
      scaffold({
        target,
        template: "default",
        templatesDirectory: path.join(root, "templates"),
        packageManager: "pnpm",
        install: false,
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    expect(exit._tag).toBe("Failure");
  });
});
