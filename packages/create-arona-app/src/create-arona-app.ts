import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Command, Prompt } from "effect/cli";
import { Config, ConfigProvider, Console, Effect, FileSystem, Option, Path, Schema } from "effect";

class ScaffoldError extends Schema.TaggedError<ScaffoldError, { readonly brand: unique symbol }>()(
  "ScaffoldError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

const TEMPLATES = {
  default: "Default template with basic setup",
  simple: "Small message-component example",
  counter: "Counter component with gateway setup",
  "rick-and-morty": "Rick and Morty example with API integration",
  serverless: "HTTP interactions with a resumable message store",
  slack: "Slack bot with Block Kit messages",
  alchemy: "Cloudflare Worker deployed with Alchemy",
} as const;

const PACKAGE_MANAGERS = {
  npm: { install: "npm install", dev: "npm run dev" },
  yarn: { install: "yarn", dev: "yarn dev" },
  pnpm: { install: "pnpm install", dev: "pnpm dev" },
  bun: { install: "bun install", dev: "bun dev" },
} as const;

type PackageManager = keyof typeof PACKAGE_MANAGERS;

const PackageManifest = Schema.Struct({ version: Schema.String });
const ProjectManifest = Schema.Record(Schema.String, Schema.Unknown);

const detectPackageManager = (userAgent: string): PackageManager =>
  (["yarn", "pnpm", "bun"] as const).find((manager) => userAgent.includes(manager)) ?? "npm";

const processReadme = (content: string, projectName: string, manager: PackageManager): string => {
  const commands = PACKAGE_MANAGERS[manager];
  return content
    .replace(/{{projectName}}/g, projectName)
    .replace(/{{installCommand}}/g, commands.install)
    .replace(/{{devCommand}}/g, commands.dev);
};

const readPackageVersion = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = new URL("../package.json", import.meta.url).pathname;
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError((cause) => new ScaffoldError({ operation: "read package version", cause })),
    );
  const decoded = Schema.decodeOption(Schema.fromJsonString(PackageManifest))(text);
  if (Option.isNone(decoded)) {
    return yield* new ScaffoldError({
      operation: "read package version",
      cause: new Error("Invalid package.json"),
    });
  }
  return decoded.value.version;
});

const readProjectManifest = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(file)
    .pipe(Effect.mapError((cause) => new ScaffoldError({ operation: "read package.json", cause })));
  const decoded = Schema.decodeOption(Schema.fromJsonString(ProjectManifest))(text);
  if (Option.isNone(decoded)) {
    return yield* new ScaffoldError({
      operation: "read package.json",
      cause: new Error("Invalid package.json"),
    });
  }
  return decoded.value;
});

const writeJson = Effect.fnUntraced(function* (file: string, value: unknown, operation: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .writeFileString(file, `${JSON.stringify(value, null, 2)}\n`)
    .pipe(Effect.mapError((cause) => new ScaffoldError({ operation, cause })));
});

const scaffold = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Console.log("Welcome to create-arona-app");

  const projectName = yield* Prompt.run(
    Prompt.String({
      message: "What is your project named?",
      default: "my-arona-app",
      validate: (input) =>
        Effect.gen(function* () {
          if (input.length === 0) return yield* Effect.fail("Project name is required");
          const taken = yield* fs
            .exists(input)
            .pipe(Effect.mapError(() => "Could not check the directory"));
          if (taken) return yield* Effect.fail("Directory already exists");
          return input;
        }),
    }),
  );

  const template = yield* Prompt.run(
    Prompt.Select({
      message: "Which template would you like to use?",
      choices: Object.entries(TEMPLATES).map(([value, description]) => ({
        title: value,
        value,
        description,
      })),
    }),
  );

  const userAgent = yield* Config.String("npm_config_user_agent").pipe(Config.withDefault(""));
  const detected = detectPackageManager(userAgent);
  const selectedManager = yield* Prompt.run(
    Prompt.Select({
      message: "Which package manager would you like to use?",
      choices: Object.keys(PACKAGE_MANAGERS).map((value) => ({
        title: value === detected ? `${value} (detected)` : value,
        value,
      })),
    }),
  );
  const isPackageManager = (value: string): value is PackageManager =>
    Object.hasOwn(PACKAGE_MANAGERS, value);
  const packageManager: PackageManager = isPackageManager(selectedManager)
    ? selectedManager
    : "npm";

  yield* Console.log("Creating your Arona app...");

  const templatePath = path.join(import.meta.dirname, "..", "templates", template);
  yield* fs
    .makeDirectory(projectName)
    .pipe(Effect.mapError((cause) => new ScaffoldError({ operation: "create directory", cause })));
  yield* fs
    .copy(templatePath, projectName)
    .pipe(Effect.mapError((cause) => new ScaffoldError({ operation: "copy template", cause })));

  const packageJsonPath = path.join(projectName, "package.json");
  const packageJson = yield* readProjectManifest(packageJsonPath);
  yield* writeJson(packageJsonPath, { ...packageJson, name: projectName }, "write package.json");

  const readmePath = path.join(projectName, "README.md");
  const readme = yield* fs
    .readFileString(readmePath)
    .pipe(Effect.mapError((cause) => new ScaffoldError({ operation: "read README", cause })));
  yield* fs
    .writeFileString(readmePath, processReadme(readme, projectName, packageManager))
    .pipe(Effect.mapError((cause) => new ScaffoldError({ operation: "write README", cause })));

  const commands = PACKAGE_MANAGERS[packageManager];
  yield* Console.log("Project created successfully!");
  yield* Console.log("Next steps:");
  yield* Console.log(`  cd ${projectName}`);
  yield* Console.log(`  ${commands.install}`);
  yield* Console.log(`  ${commands.dev}`);
});

const run = Effect.gen(function* () {
  const version = yield* readPackageVersion();
  yield* Command.run(
    Command.make("create-arona-app", {}, () =>
      scaffold.pipe(
        Effect.catchCause((cause) =>
          Console.error("Failed to create project", cause).pipe(
            Effect.andThen(Effect.failCause(cause)),
          ),
        ),
      ),
    ).pipe(Command.withDescription("Create a new Arona app with a single command")),
    { version },
  );
});

export const main = run;

NodeRuntime.runMain(
  main.pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
    Effect.provide(NodeServices.layer),
  ),
);
