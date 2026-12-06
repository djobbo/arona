import fs from "fs-extra";
import path from "path";
import { Effect, Option } from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import { attempt, cliError, type CliError } from "../errors";
import { findPackageRoot, packageManifest } from "../paths";
import { detectPackageManager, projectRoot, type PackageManagerName } from "../project";
import { runChecked } from "../process";

export const PACKAGE_VERSION = packageManifest(import.meta.url).version ?? "0.0.0";

interface Template {
  readonly name: string;
  readonly description: string;
}

const templatesDirectory = (): string => path.join(findPackageRoot(import.meta.url), "templates");

export const listTemplates = (directory: string): ReadonlyArray<Template> => {
  if (!fs.existsSync(directory)) {
    throw new Error(
      "The bundled templates are missing. Reinstall the arona package, or run `pnpm build` in the repository.",
    );
  }
  return fs
    .readdirSync(directory)
    .filter((entry) => fs.statSync(path.join(directory, entry)).isDirectory())
    .sort()
    .map((name) => {
      const manifestPath = path.join(directory, name, "package.json");
      const description = fs.existsSync(manifestPath)
        ? (fs.readJsonSync(manifestPath) as { description?: string }).description
        : undefined;
      return { name, description: description ?? name };
    });
};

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
export const scaffold = (options: ScaffoldOptions): Effect.Effect<void, CliError> =>
  Effect.gen(function* () {
    const targetPath = path.resolve(options.target);

    if (fs.existsSync(targetPath)) {
      return yield* cliError(
        `${targetPath} already exists`,
        new Error("Target directory exists"),
        "Pick another project name, or remove the directory first.",
      );
    }

    const templatePath = path.join(options.templatesDirectory, options.template);
    if (!fs.existsSync(templatePath)) {
      return yield* cliError(
        `Template "${options.template}" does not exist`,
        new Error("Missing template"),
        "Run `arona create <name> --template <template>` with one of the bundled templates.",
      );
    }

    yield* Effect.log("Creating your Arona app...");
    yield* attempt("Could not create the project directory", () => fs.mkdir(targetPath));
    yield* attempt("Could not copy the template", () => fs.copy(templatePath, targetPath));

    const packageJsonPath = path.join(targetPath, "package.json");
    if (fs.existsSync(packageJsonPath)) {
      const manifest = (yield* attempt("Could not read package.json", () =>
        fs.readJson(packageJsonPath),
      )) as Record<string, unknown>;
      manifest["name"] = path.basename(targetPath);
      yield* attempt("Could not write package.json", () =>
        fs.writeJson(packageJsonPath, manifest, { spaces: 2 }),
      );
    }

    const readmePath = path.join(targetPath, "README.md");
    if (fs.existsSync(readmePath)) {
      const content = (yield* attempt("Could not read README.md", () =>
        fs.readFile(readmePath, "utf8"),
      )) as string;
      const manager = detectPackageManager(targetPath, null);
      yield* attempt("Could not write README.md", () =>
        fs.writeFile(
          readmePath,
          substituteReadme(
            content,
            path.basename(targetPath),
            manager.install,
            devInstruction(manager.name),
          ),
        ),
      );
    }

    if (options.install) {
      yield* Effect.log(`Installing dependencies with ${options.packageManager}...`);
      const manager = detectPackageManager(targetPath, null);
      yield* runChecked(manager.installArgv, { cwd: targetPath }, "Dependency install");
    }

    yield* Effect.log(`Project created at ${targetPath}`);
    yield* Effect.log("Next steps:");
    const relative = path.relative(process.cwd(), targetPath);
    yield* Effect.log(
      `  cd ${relative === "" || relative.startsWith("..") ? targetPath : relative}`,
    );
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

export const createCommand = Command.make(
  "create",
  { name, template, packageManager, install, cwd },
  ({ name, template, packageManager, install, cwd }) =>
    Effect.gen(function* () {
      const root = projectRoot(cwd);
      const directory = templatesDirectory();
      const templates = listTemplates(directory);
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

      const detected = detectPackageManager(root);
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

      yield* scaffold({
        target,
        template: pickedTemplate,
        templatesDirectory: directory,
        packageManager: pickedManager as PackageManagerName,
        install,
      });
    }),
).pipe(Command.withDescription("Create a new Arona app from a template."));
