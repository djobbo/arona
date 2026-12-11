import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Duration, Effect, Path, Result, Schedule, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { auditWorkspace, formatFindings, loadWorkspace } from "./package-contract.ts";
import {
  formatPublishReport,
  publishArgs,
  publishFailure,
  publishPlan,
  type PublishOutcome,
} from "./publish-plan.ts";
import { runInherited, runSucceeds } from "./tooling.ts";

class PublishError extends Schema.TaggedError<PublishError, { readonly brand: unique symbol }>()(
  "PublishError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const RETRIES = 2;

const repositoryRoot = Effect.fnUntraced(function* () {
  const path = yield* Path.Path;
  return yield* path
    .fromFileUrl(new URL("..", import.meta.url))
    .pipe(
      Effect.mapError(
        (cause) => new PublishError({ message: "Could not resolve the repository root.", cause }),
      ),
    );
});

const publish = Effect.fnUntraced(function* (
  tag: string,
  options: { readonly skipExisting: boolean; readonly dryRun: boolean },
) {
  const root = yield* repositoryRoot();
  const workspace = yield* loadWorkspace(root);

  const findings = auditWorkspace(workspace.packages, workspace.rootVersion);
  if (findings.length > 0) {
    return yield* new PublishError({
      message: `The package contract failed; fix these before publishing:\n${formatFindings(findings)}`,
    });
  }

  const plan = publishPlan(
    workspace.packages
      .filter((pkg) => pkg.manifest.private !== true)
      .map((pkg) => ({
        directory: pkg.directory,
        name: pkg.manifest.name,
        version: pkg.manifest.version,
        dependencies: pkg.manifest.dependencies,
      })),
  );
  if (plan.cycle.length > 0) {
    return yield* new PublishError({
      message: `Workspace dependencies form a cycle between: ${plan.cycle.join(", ")}`,
    });
  }

  const mode = options.dryRun ? "dry-run" : "publish";
  const schedule = Schedule.recurs(RETRIES).pipe(
    Schedule.addDelay((metadata) => Effect.succeed(Duration.seconds(5 * (metadata.attempt + 1)))),
  );

  yield* Console.log(
    `${options.dryRun ? "Dry run for" : "Publishing"} ${plan.order.length} package(s) with tag ${tag}.`,
  );

  const outcomes: Array<PublishOutcome> = [];
  for (const pkg of plan.order) {
    if (options.skipExisting) {
      const exists = yield* runSucceeds(
        "vp",
        ["pm", "view", `${pkg.name}@${pkg.version}`, "version"],
        root,
      );
      if (exists) {
        outcomes.push({ name: pkg.name, version: pkg.version, status: "skipped" });
        yield* Console.log(`Skipping ${pkg.name}@${pkg.version} (already published)`);
        continue;
      }
    }

    const publishOnce = Effect.gen(function* () {
      yield* Console.log(`Publishing ${pkg.name}@${pkg.version} from ${pkg.directory}`);
      yield* runInherited("vp", publishArgs(pkg.directory, tag, mode), root);
    });
    const attempt = mode === "dry-run" ? publishOnce : publishOnce.pipe(Effect.retry(schedule));
    const result = yield* attempt.pipe(
      Effect.tapError((error) =>
        Console.error(`Publish failed for ${pkg.name}@${pkg.version}: ${error.message}`),
      ),
      Effect.result,
    );

    if (Result.isFailure(result)) {
      outcomes.push({
        name: pkg.name,
        version: pkg.version,
        status: "failed",
        detail: result.failure.message,
      });
      continue;
    }
    outcomes.push({
      name: pkg.name,
      version: pkg.version,
      status: mode === "dry-run" ? "dry-run" : "published",
    });
  }

  yield* Console.log(formatPublishReport(outcomes));

  const failure = publishFailure(outcomes);
  if (failure !== undefined) {
    return yield* new PublishError({ message: failure });
  }

  yield* Console.log(
    options.dryRun
      ? "Dry run complete; nothing was published."
      : `Published ${outcomes.length} package(s) with tag ${tag}.`,
  );
});

const tag = Argument.String("tag").pipe(
  Argument.withSchema(Schema.NonEmptyString),
  Argument.withDescription("npm dist-tag, for example nightly or latest"),
);

const skipExisting = Flag.Boolean("skip-existing").pipe(
  Flag.withDescription("Skip packages whose version is already published"),
  Flag.withDefault(false),
);

const dryRun = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Run the package contract and pack every package without publishing"),
  Flag.withDefault(false),
);

const command = Command.make(
  "publish",
  { tag, skipExisting, dryRun },
  ({ tag, skipExisting, dryRun }) => publish(tag, { skipExisting, dryRun }),
).pipe(
  Command.withDescription(
    "Audit and publish every workspace package in dependency order with two retries",
  ),
);

const cliVersion = "0.0.0";

NodeRuntime.runMain(
  Command.run(command, { version: cliVersion }).pipe(Effect.provide(NodeServices.layer)),
);
