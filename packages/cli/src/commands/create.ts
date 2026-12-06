import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import type { ChildProcessSpawner } from "effect/process";
import { cliError, type CliError } from "../errors";
import { templatesDirectory } from "../paths";
import {
  detectPackageManager,
  managerFor,
  PackageJsonSchema,
  PackageManagerNameSchema,
  projectRoot,
  type PackageManagerName,
} from "../project";
import { runChecked } from "../process";

interface Template {
  readonly name: string;
  readonly description: string;
}

const TemplateManifestSchema = Schema.Struct({
  description: Schema.optional(Schema.String),
});

const isJsonRecord = (value: Schema.Json): value is Record<string, Schema.Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const listTemplates = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(directory).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* cliError(
      "The bundled templates are missing",
      new Error(`Missing ${directory}`),
      "Reinstall @arona/cli, or run `pnpm build` in the repository.",
    );
  }

  const entries = yield* fs
    .readDirectory(directory)
    .pipe(Effect.mapError((cause) => cliError("Could not read the templates directory", cause)));
  const templates: Template[] = [];
  for (const name of entries.sort()) {
    const templatePath = path.join(directory, name);
    const info = yield* fs.stat(templatePath).pipe(Effect.option);
    if (info._tag === "None" || info.value.type !== "Directory") continue;

    const manifestPath = path.join(templatePath, "package.json");
    const manifest = (yield* fs.exists(manifestPath).pipe(Effect.orElseSucceed(() => false)))
      ? yield* Schema.decodeEffect(Schema.fromJsonString(TemplateManifestSchema))(
          yield* fs.readFileString(manifestPath).pipe(Effect.orElseSucceed(() => "{}")),
        ).pipe(Effect.orElseSucceed(() => ({ description: undefined })))
      : { description: undefined };
    templates.push({ name, description: manifest.description ?? name });
  }
  return templates;
});

const substituteReadme = (
  content: string,
  projectName: string,
  installCommand: string,
  devCommand: string,
): string =>
  content
    .replace(/{{projectName}}/g, projectName)
    .replace(/{{installCommand}}/g, installCommand)
    .replace(/{{devCommand}}/g, devCommand);

export const validProjectName = (input: string): boolean =>
  input.length > 0 && input !== "." && input !== ".." && !/[\\/]/.test(input) && !/\s/.test(input);

const devInstruction = (manager: PackageManagerName): string =>
  manager === "npm" ? "npm run dev" : `${manager} dev`;

export interface ScaffoldOptions {
  readonly target: string;
  readonly template: string;
  readonly templatesDirectory: string;
  readonly packageManager: PackageManagerName;
  readonly install: boolean;
}

/** Copies one template and rewrites its package name and README placeholders. */
export const scaffold = Effect.fnUntraced(function* (
  options: ScaffoldOptions,
): Effect.fn.Return<
  void,
  CliError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const targetPath = path.resolve(options.target);

  if (yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false))) {
    return yield* cliError(
      `${targetPath} already exists`,
      new Error("Target directory exists"),
      "Pick another project name, or remove the directory first.",
    );
  }

  const templatePath = path.join(options.templatesDirectory, options.template);
  if (!(yield* fs.exists(templatePath).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* cliError(
      `Template "${options.template}" does not exist`,
      new Error("Missing template"),
      "Run `arona create <name> --template <template>` with one of the bundled templates.",
    );
  }

  yield* Effect.log("Creating your Arona app...");
  yield* fs
    .makeDirectory(targetPath)
    .pipe(
      Effect.mapError((cause) =>
        cliError(
          "Could not create the project directory",
          cause,
          "Check the parent directory permissions.",
        ),
      ),
    );
  yield* fs
    .copy(templatePath, targetPath)
    .pipe(Effect.mapError((cause) => cliError("Could not copy the template", cause)));

  const packageJsonPath = path.join(targetPath, "package.json");
  if (yield* fs.exists(packageJsonPath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs
      .readFileString(packageJsonPath)
      .pipe(Effect.mapError((cause) => cliError("Could not read package.json", cause)));
    // Validate the fields the CLI relies on, then edit the original JSON
    // document so `type`, `description` and unknown keys survive the copy.
    yield* Schema.decodeEffect(Schema.fromJsonString(PackageJsonSchema))(raw).pipe(
      Effect.mapError((cause) => cliError("Could not decode package.json", cause)),
    );
    const document = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(raw).pipe(
      Effect.mapError((cause) => cliError("Could not decode package.json", cause)),
    );
    if (!isJsonRecord(document)) {
      return yield* cliError(
        "package.json is not a JSON object",
        new Error("Invalid package.json"),
        "Restore the template's package.json, then run `arona create` again.",
      );
    }
    yield* fs
      .writeFileString(
        packageJsonPath,
        `${JSON.stringify({ ...document, name: path.basename(targetPath) }, null, 2)}\n`,
      )
      .pipe(Effect.mapError((cause) => cliError("Could not write package.json", cause)));
  }

  const readmePath = path.join(targetPath, "README.md");
  if (yield* fs.exists(readmePath).pipe(Effect.orElseSucceed(() => false))) {
    const content = yield* fs
      .readFileString(readmePath)
      .pipe(Effect.mapError((cause) => cliError("Could not read README.md", cause)));
    const manager = managerFor(options.packageManager);
    yield* fs
      .writeFileString(
        readmePath,
        substituteReadme(
          content,
          path.basename(targetPath),
          manager.install,
          devInstruction(manager.name),
        ),
      )
      .pipe(Effect.mapError((cause) => cliError("Could not write README.md", cause)));
  }

  if (options.install) {
    const manager = managerFor(options.packageManager);
    yield* Effect.log(`Installing dependencies with ${manager.name}...`);
    yield* runChecked(manager.installArgv, { cwd: targetPath }, "Dependency install");
  }

  yield* Effect.log(`Project created at ${targetPath}`);
  yield* Effect.log("Next steps:");
  const relative = path.relative(process.cwd(), targetPath);
  yield* Effect.log(`  cd ${relative === "" || relative.startsWith("..") ? targetPath : relative}`);
  yield* Effect.log(`  ${devInstruction(options.packageManager)}`);
  yield* Effect.log("Happy coding! 🚀");
});

const name = Argument.String("name").pipe(Argument.optional);

const template = Flag.String("template").pipe(
  Flag.optional,
  Flag.withDescription("Template to scaffold, for example default or slack."),
);

const packageManager = Flag.Literals("package-manager", ["npm", "pnpm", "yarn", "bun"]).pipe(
  Flag.optional,
  Flag.withDescription("Package manager used for the install step."),
);

const install = Flag.Boolean("install").pipe(
  Flag.withDefault(true),
  Flag.withDescription("Install dependencies after scaffolding. Use --no-install to skip."),
);

const cwd = Flag.String("cwd").pipe(
  Flag.withDefault("."),
  Flag.withDescription("Directory to create the project in."),
);

const choose = (
  provided: Option.Option<string>,
  message: string,
  choices: ReadonlyArray<{
    readonly title: string;
    readonly value: string;
    readonly description?: string;
  }>,
): Effect.Effect<string, CliError, Command.Environment> =>
  Option.match(provided, {
    onNone: () =>
      Prompt.run(
        Prompt.Select({
          message,
          choices: choices.map((choice) => ({
            title: choice.title,
            value: choice.value,
            ...(choice.description === undefined ? {} : { description: choice.description }),
          })),
        }),
      ).pipe(Effect.mapError((cause) => cliError(message, cause))),
    onSome: (value) => Effect.succeed(value),
  });

const decodeManager = (value: string): Effect.Effect<PackageManagerName, CliError> =>
  Schema.is(PackageManagerNameSchema)(value)
    ? Effect.succeed(value)
    : Effect.fail(
        cliError(
          `"${value}" is not a package manager`,
          new Error("Unknown package manager"),
          "Choose one of: npm, pnpm, yarn, bun.",
        ),
      );

export const createCommand = Command.make(
  "create",
  { name, template, packageManager, install, cwd },
  ({ name, template, packageManager, install, cwd }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* projectRoot(cwd);
      const directory = yield* templatesDirectory(import.meta.url).pipe(
        Effect.mapError((cause) =>
          cliError(
            "Could not locate the bundled templates",
            cause,
            "Reinstall @arona/cli, or run `pnpm build` in the repository.",
          ),
        ),
      );
      const templates = yield* listTemplates(directory);
      const templateNames = templates.map((entry) => entry.name);

      const projectName = yield* Option.match(name, {
        onNone: () =>
          Prompt.run(
            Prompt.String({
              message: "What is your project named?",
              default: "my-arona-app",
              validate: (input) =>
                validProjectName(input)
                  ? Effect.succeed(input)
                  : Effect.fail("Use a directory name without spaces or slashes"),
            }),
          ).pipe(Effect.mapError((cause) => cliError("Could not read the project name", cause))),
        onSome: (value) =>
          validProjectName(value)
            ? Effect.succeed(value)
            : Effect.fail(
                cliError(
                  `"${value}" is not a valid project name`,
                  new Error("Invalid project name"),
                  "Use a directory name without spaces or slashes.",
                ),
              ),
      });

      const target = path.resolve(root, projectName);
      const pickedTemplate = yield* choose(
        template,
        "Which template would you like to use?",
        templates.map((entry) => ({
          title: entry.name,
          value: entry.name,
          description: entry.description,
        })),
      );
      if (!templateNames.includes(pickedTemplate)) {
        return yield* cliError(
          `Template "${pickedTemplate}" does not exist`,
          new Error("Unknown template"),
          `Choose one of: ${templateNames.join(", ")}.`,
        );
      }

      const detected = yield* detectPackageManager(root);
      const pickedManager = yield* choose(
        packageManager,
        "Which package manager would you like to use?",
        [
          {
            title: `${detected.name}${detected.name === "pnpm" ? " (detected)" : ""}`,
            value: detected.name,
          },
          ...(["npm", "pnpm", "yarn", "bun"] as const)
            .filter((entry) => entry !== detected.name)
            .map((entry) => ({ title: entry, value: entry })),
        ],
      );
      const manager = yield* decodeManager(pickedManager);

      yield* scaffold({
        target,
        template: pickedTemplate,
        templatesDirectory: directory,
        packageManager: manager,
        install,
      });
    }),
).pipe(Command.withDescription("Create a new Arona app from a template."));
