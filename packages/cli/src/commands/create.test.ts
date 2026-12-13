import fs from "fs";
import os from "os";
import path from "path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, Schema } from "effect";
import { afterEach, describe, expect, it } from "@effect/vitest";
import { listTemplates, scaffold, validProjectName } from "./create";

const roots: string[] = [];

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

const ScaffoldedManifest = Schema.Struct({
  name: Schema.String,
  type: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  custom: Schema.optional(Schema.Struct({ keep: Schema.Boolean })),
});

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
  it.effect("reads template names and descriptions", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      const templates = yield* listTemplates(path.join(root, "templates"));
      expect(templates).toEqual([{ name: "default", description: "Default bot" }]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("scaffold", () => {
  it.effect("copies a template and rewrites its name and README", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      const target = path.join(root, "my-bot");

      yield* scaffold({
        target,
        template: "default",
        templatesDirectory: path.join(root, "templates"),
        packageManager: "pnpm",
        install: false,
      });

      const text = fs.readFileSync(path.join(target, "package.json"), "utf8");
      const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(ScaffoldedManifest))(text);
      expect(manifest.name).toBe("my-bot");
      expect(manifest.type).toBe("module");
      expect(manifest.description).toBe("Default bot");
      expect(manifest.custom).toEqual({ keep: true });
      const readme = fs.readFileSync(path.join(target, "README.md"), "utf8");
      expect(readme).toContain("# my-bot");
      expect(readme).toContain("pnpm install");
      expect(readme).toContain("pnpm dev");
      expect(readme).not.toContain("{{");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails instead of overwriting an existing directory", () =>
    Effect.gen(function* () {
      const root = makeRoot();
      const target = path.join(root, "exists");
      fs.mkdirSync(target);

      const exit = yield* Effect.exit(
        scaffold({
          target,
          template: "default",
          templatesDirectory: path.join(root, "templates"),
          packageManager: "pnpm",
          install: false,
        }),
      );

      expect(Exit.isFailure(exit)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
