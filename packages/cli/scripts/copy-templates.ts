import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Config,
  ConfigProvider,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  PlatformError,
  Schema,
} from "effect";
import {
  LOCAL_PACKAGE_VERSION,
  TEMPLATE_TSCONFIG,
  templatePackageJson,
} from "./template-config.ts";

/**
 * Copies `examples/` into the published template directory. Every filesystem,
 * path, and console operation goes through Effect; there is no `fs-extra`,
 * `node:path`, or top-level async.
 */

class TemplatesError extends Schema.TaggedError<
  TemplatesError,
  { readonly brand: unique symbol }
>()("TemplatesError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const IGNORED_FILES = [
  ".env",
  ".env.*",
  ".turbo",
  ".arona",
  "*.sqlite",
  "*.db",
  "node_modules",
  "dist",
  ".alchemy",
  "vite.config.ts",
  "*.test.ts",
  ".git",
  ".DS_Store",
  "*.log",
];

/** Examples that depend on this repository's layout and are not templates. */
const REPO_ONLY_EXAMPLES = ["production"];

const isIgnored = (path: string): boolean => {
  if (path.endsWith(".env.example")) return false;
  if (REPO_ONLY_EXAMPLES.some((name) => path.split(/[\\/]/).includes(name))) return true;
  return IGNORED_FILES.some((pattern) => {
    if (pattern.includes("*")) {
      return new RegExp(pattern.replace(".", "\\.").replace("*", ".*")).test(path);
    }
    return path.includes(pattern);
  });
};

const TemplatePackageJsonSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  private: Schema.optional(Schema.Boolean),
  type: Schema.optional(Schema.String),
  module: Schema.optional(Schema.String),
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const readJson = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError((cause) => new TemplatesError({ message: `Could not read ${file}`, cause })),
    );
  const decoded = Schema.decodeOption(Schema.fromJsonString(TemplatePackageJsonSchema))(text);
  if (Option.isNone(decoded)) {
    return yield* new TemplatesError({ message: `Could not parse ${file}` });
  }
  return decoded.value;
});

const writeJson = Effect.fnUntraced(function* (file: string, value: unknown) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(file, `${JSON.stringify(value, null, "\t")}\n`);
});

const copyTree: (
  from: string,
  to: string,
) => Effect.Effect<
  void,
  PlatformError.PlatformError | TemplatesError,
  FileSystem.FileSystem | Path.Path
> = Effect.fnUntraced(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(to, { recursive: true });
  for (const entry of yield* fs.readDirectoryEntries(from)) {
    const source = path.join(from, entry.name);
    if (isIgnored(source)) continue;
    const destination = path.join(to, entry.name);
    if (entry.type === "Directory") {
      yield* copyTree(source, destination);
    } else {
      yield* fs.copyFile(source, destination);
    }
  }
});

const prepareTemplate = Effect.fnUntraced(function* (
  templatePath: string,
  readmeTemplate: string,
  localVersion: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packageJsonPath = path.join(templatePath, "package.json");
  const packageJson = yield* readJson(packageJsonPath);

  yield* writeJson(packageJsonPath, templatePackageJson(packageJson, undefined, localVersion));
  yield* writeJson(path.join(templatePath, "tsconfig.json"), TEMPLATE_TSCONFIG);
  yield* fs.writeFileString(path.join(templatePath, "README.md"), readmeTemplate);

  // Examples carry repo-only aliases, so the config is generated rather than
  // copied. Templates without a `vp build` script have no bot to run.
  if (packageJson.scripts?.dev?.includes("vp build") === true) {
    const devtools =
      packageJson.dependencies?.["@arona/devtools"] === undefined
        ? ""
        : 'import { DevToolsVite } from "@arona/devtools/node";\n';
    const plugins =
      packageJson.dependencies?.["@arona/devtools"] === undefined
        ? `Arona.plugin({ entry: "./src/index.ts" })`
        : `Arona.plugin({ entry: "./src/index.ts" }), DevToolsVite.plugin({ dispatch: true })`;
    yield* fs.writeFileString(
      path.join(templatePath, "vite.config.ts"),
      `import Arona from "@arona/plugin-vite";\n${devtools}import { defineConfig } from "vite-plus";\n\nexport default defineConfig({\n  plugins: [${plugins}],\n});\n`,
    );
  }
});

const updatePackageReadme = Effect.fnUntraced(function* (
  templates: ReadonlyArray<string>,
  templatesDir: string,
  packageReadme: string,
  readmeTemplate: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lines: Array<string> = [];
  for (const template of templates) {
    const packageJson = yield* readJson(path.join(templatesDir, template, "package.json"));
    lines.push(`- \`${template}\` - ${packageJson.description ?? ""}`);
  }
  const content = readmeTemplate.replace("{{templatesList}}", lines.join("\n"));
  yield* fs.writeFileString(packageReadme, content);
});

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptsDir = import.meta.dirname;
  const packageDir = path.join(scriptsDir, "..");
  const rootDir = path.join(packageDir, "..", "..");
  const templatesDir = path.join(packageDir, "templates");
  const packageReadme = path.join(packageDir, "README.md");
  const templateReadme = yield* fs.readFileString(path.join(scriptsDir, "readme-template.md"));
  const packageReadmeTemplate = yield* fs.readFileString(
    path.join(scriptsDir, "package-readme-template.md"),
  );
  const localVersion = yield* Config.String("ARONA_TEMPLATE_PACKAGE_VERSION").pipe(
    Config.withDefault(LOCAL_PACKAGE_VERSION),
  );

  if (yield* fs.exists(templatesDir)) {
    yield* fs.remove(templatesDir, { recursive: true, force: true });
  }
  yield* copyTree(path.join(rootDir, "examples"), templatesDir);

  const templates = yield* fs.readDirectory(templatesDir);
  for (const template of templates) {
    yield* prepareTemplate(path.join(templatesDir, template), templateReadme, localVersion);
  }
  yield* updatePackageReadme(templates, templatesDir, packageReadme, packageReadmeTemplate);
  yield* Console.log("Templates copied and READMEs updated");
});

NodeRuntime.runMain(
  program.pipe(
    Effect.mapError((cause) =>
      cause instanceof TemplatesError
        ? cause
        : new TemplatesError({ message: "Template copy failed", cause }),
    ),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
    Effect.provide(NodeServices.layer),
  ),
);
