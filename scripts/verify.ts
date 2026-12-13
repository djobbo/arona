import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { auditWorkspace, formatFindings, loadWorkspace } from "./package-contract.ts";
import { commandText, runInherited } from "./tooling.ts";

/**
 * One command for the swarm gate: the existing repository gate plus the
 * package publishing audit. The gate itself is composed, not reimplemented.
 */

class VerifyError extends Schema.TaggedError<VerifyError, { readonly brand: unique symbol }>()(
  "VerifyError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.String),
  },
) {}

interface GateStep {
  readonly label: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

const gate: ReadonlyArray<GateStep> = [
  { label: "install", command: "vp", args: ["install", "--frozen-lockfile"] },
  { label: "check", command: "vpr", args: ["check"] },
  { label: "test", command: "vpr", args: ["test"] },
  { label: "build", command: "vpr", args: ["build"] },
];

const audit = Effect.fnUntraced(function* (root: string) {
  const workspace = yield* loadWorkspace(root);
  const findings = auditWorkspace(workspace.packages, workspace.rootVersion);
  if (findings.length > 0) {
    return yield* new VerifyError({
      message: `The package contract failed:\n${formatFindings(findings)}`,
    });
  }
  for (const pkg of workspace.packages) {
    yield* Console.log(`  ok  ${pkg.manifest.name}@${pkg.manifest.version}  (${pkg.directory})`);
  }
  yield* Console.log(
    `Package contract: ${workspace.packages.length} package(s) match version ${workspace.rootVersion}.`,
  );
});

const verify = Effect.fnUntraced(function* (options: {
  readonly skipInstall: boolean;
  readonly auditOnly: boolean;
}) {
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url)).pipe(
    Effect.mapError(
      (cause) =>
        new VerifyError({
          message: "Could not resolve the repository root.",
          cause: cause.message,
        }),
    ),
  );

  if (!options.auditOnly) {
    const steps = gate.filter((step) => !(step.label === "install" && options.skipInstall));
    for (const step of steps) {
      yield* Console.log(`\n▸ ${step.label}: ${commandText(step.command, step.args)}`);
      yield* runInherited(step.command, step.args, root).pipe(
        Effect.mapError(
          (cause) =>
            new VerifyError({
              message: `swarm:verify failed at "${step.label}": ${cause.message}`,
              cause: cause.message,
            }),
        ),
      );
    }
  }

  yield* Console.log("\n▸ package contract");
  yield* audit(root);
  yield* Console.log(options.auditOnly ? "Package audit passed." : "\nswarm:verify passed.");
});

const skipInstall = Flag.Boolean("skip-install").pipe(
  Flag.withDescription("Skip the frozen install; useful when node_modules is already current"),
  Flag.withDefault(false),
);

const auditOnly = Flag.Boolean("audit-only").pipe(
  Flag.withDescription("Only run the package contract audit"),
  Flag.withDefault(false),
);

const command = Command.make(
  "swarm:verify",
  { skipInstall, auditOnly },
  ({ skipInstall, auditOnly }) => verify({ skipInstall, auditOnly }),
).pipe(
  Command.withDescription("Run install, check, test, build, and the package publishing audit"),
);

const cliVersion = "0.0.0";

NodeRuntime.runMain(
  Command.run(command, { version: cliVersion }).pipe(Effect.provide(NodeServices.layer)),
);
