import path from "node:path";
import dotenv from "dotenv";
import { Data } from "effect";
import { build } from "./build";
import { dev } from "./dev";

export type CliCommand = Data.TaggedEnum<{
  Dev: { readonly entry: string };
  Build: { readonly entry: string };
  Help: {};
  Error: { readonly message: string };
}>;

export const CliCommand = Data.taggedEnum<CliCommand>();

const usage = [
  "Usage: arona <command> [options]",
  "Commands:",
  "  dev <entry-point>    Start the development watcher.",
  "  build <entry-point>  Build the bot for production.",
].join("\n");

/**
 * Parses the CLI arguments without touching the process or filesystem, so the
 * behaviour can be unit tested.
 */
export const parseArgs = (argv: ReadonlyArray<string>): CliCommand => {
  const [, , command, entryPoint] = argv;

  switch (command) {
    case "dev":
    case "build": {
      if (!entryPoint) {
        return CliCommand.Error({
          message: `Please provide an entry point file path.\n\n${usage}`,
        });
      }
      const entry = path.resolve(process.cwd(), entryPoint);
      return command === "dev" ? CliCommand.Dev({ entry }) : CliCommand.Build({ entry });
    }
    case undefined:
    case "help":
      return CliCommand.Help();
    default:
      return CliCommand.Error({ message: `Unknown command: ${command}\n\n${usage}` });
  }
};

export interface CliDependencies {
  readonly dev?: typeof dev;
  readonly build?: typeof build;
  readonly exit?: (code: number) => void;
  readonly log?: (...args: ReadonlyArray<unknown>) => void;
  readonly error?: (...args: ReadonlyArray<unknown>) => void;
}

/** Runs the CLI. Exported with injectable dependencies for tests. */
export const run = async (
  argv: ReadonlyArray<string> = process.argv,
  dependencies: CliDependencies = {},
): Promise<void> => {
  dotenv.config({ path: path.resolve(process.cwd(), ".env") });

  const command = parseArgs(argv);
  const log = dependencies.log ?? console.log;
  const error = dependencies.error ?? console.error;
  const exit = dependencies.exit ?? ((code: number) => process.exit(code));

  await CliCommand.$match(command, {
    Help: async () => {
      log(usage);
    },
    Error: async (command) => {
      error(command.message);
      exit(1);
    },
    Build: async (command) => {
      await (dependencies.build ?? build)(command.entry);
    },
    Dev: async (command) => {
      await (dependencies.dev ?? dev)(command.entry);
    },
  });
};
