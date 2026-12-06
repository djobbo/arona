import { Effect } from "effect";
import { Command } from "effect/cli";
import { PACKAGE_VERSION, createCommand } from "./commands/create";
import { deployCommand } from "./commands/deploy";
import { devCommand } from "./commands/dev";
import { doctorCommand } from "./commands/doctor";
import { previewCommand } from "./commands/preview";
import { CliError } from "./errors";

/** The `arona` command tree. */
export const command = Command.make("arona").pipe(
  Command.withDescription("Create, run, preview, diagnose and deploy an Arona bot."),
  Command.withSubcommands([
    createCommand,
    devCommand,
    previewCommand,
    doctorCommand,
    deployCommand,
  ]),
);

/** Fails with a clean message and fix instead of a stack for expected errors. */
const reportCliError = (error: CliError): Effect.Effect<void> =>
  Effect.sync(() => {
    console.error(`✗ ${error.message}`);
    if (error.fix !== undefined) console.error(`Fix: ${error.fix}`);
    process.exitCode = 1;
  });

/** The `arona` entry point. */
export const main: Effect.Effect<void, Error, Command.Environment> = Effect.suspend(() =>
  Command.runWith(command, { version: PACKAGE_VERSION })(process.argv.slice(2)),
).pipe(Effect.catchIf((error): error is CliError => error instanceof CliError, reportCliError));

export { CliError, cliError } from "./errors";
export { createCommand } from "./commands/create";
export { deployCommand } from "./commands/deploy";
export { devCommand } from "./commands/dev";
export { doctorCommand } from "./commands/doctor";
export { previewCommand } from "./commands/preview";
export { detectDeployTarget } from "./commands/deploy";
export type { DeployTarget } from "./commands/deploy";
