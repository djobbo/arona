import { Effect } from "effect";
import { Command } from "effect/cli";
import { createCommand } from "./commands/create";
import { deployCommand } from "./commands/deploy";
import { devCommand } from "./commands/dev";
import { doctorCommand } from "./commands/doctor";
import { previewCommand } from "./commands/preview";
import { CliError, cliError } from "./errors";
import { packageManifest } from "./paths";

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

const handleCliError = <A, E, R>(effect: Effect.Effect<A, E | CliError, R>) =>
  effect.pipe(
    Effect.catchIf((error): error is CliError => error instanceof CliError, reportCliError),
  );

const version = Effect.gen(function* () {
  const manifest = yield* packageManifest(import.meta.url).pipe(
    Effect.mapError((cause) => cliError("Could not read the @arona/cli manifest", cause)),
  );
  return manifest.version ?? "0.0.0";
});

/** The `arona` entry point. */
export const main: Effect.Effect<void, Error, Command.Environment> = Effect.gen(function* () {
  const cliVersion = yield* version;
  return yield* Command.runWith(command, { version: cliVersion })(process.argv.slice(2));
}).pipe(handleCliError);

/**
 * Runs only `arona create` over the given argv.
 *
 * `create-arona-app` delegates here so both entry points share one scaffold
 * implementation, prompt set, and template directory.
 */
export const createMain = (
  argv: ReadonlyArray<string>,
): Effect.Effect<void, Error, Command.Environment> =>
  Effect.gen(function* () {
    const cliVersion = yield* version;
    return yield* Command.runWith(createCommand, { version: cliVersion })(argv);
  }).pipe(handleCliError);

export { CliError, cliError } from "./errors";
export { createCommand } from "./commands/create";
export { deployCommand } from "./commands/deploy";
export { devCommand } from "./commands/dev";
export { doctorCommand } from "./commands/doctor";
export { previewCommand } from "./commands/preview";
export { detectDeployTarget } from "./commands/deploy";
export type { DeployTarget } from "./commands/deploy";
