import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Duration, Effect, FileSystem, Path, Result, Schedule, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

class PublishError extends Schema.TaggedError<PublishError, { readonly brand: unique symbol }>()(
  "PublishError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const RETRIES = 2;

const run = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, {
        cwd,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }),
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new PublishError({
            message: `Could not run ${[command, ...args].join(" ")}`,
            cause,
          }),
      ),
    );
  if (code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new PublishError({
      message: `${[command, ...args].join(" ")} exited with ${code}`,
    });
  }
});

const publishPackage = Effect.fnUntraced(function* (directory: string, tag: string, cwd: string) {
  const publishOnce = Effect.gen(function* () {
    yield* Console.log(`Publishing ${directory}`);
    yield* run(
      "vp",
      [
        "pm",
        "publish",
        directory,
        "--tag",
        tag,
        "--access",
        "public",
        "--no-git-checks",
        "--provenance",
      ],
      cwd,
    );
  });

  const schedule = Schedule.recurs(RETRIES).pipe(
    Schedule.addDelay((metadata) => Effect.succeed(Duration.seconds(5 * (metadata.attempt + 1)))),
  );

  const result = yield* publishOnce.pipe(
    Effect.tapError((error) => Console.error(`Publish failed for ${directory}: ${error.message}`)),
    Effect.retry(schedule),
    Effect.result,
  );

  if (Result.isSuccess(result)) {
    return true;
  }

  yield* Console.error(`Publish failed for ${directory} after ${RETRIES + 1} attempts.`);
  return false;
});

const publish = Effect.fnUntraced(function* (tag: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path
    .fromFileUrl(new URL("..", import.meta.url))
    .pipe(
      Effect.mapError(
        (cause) => new PublishError({ message: "Could not resolve the repository root.", cause }),
      ),
    );
  const packagesDirectory = path.join(root, "packages");
  const entries = yield* fs
    .readDirectory(packagesDirectory)
    .pipe(
      Effect.mapError(
        (cause) => new PublishError({ message: `Could not read ${packagesDirectory}`, cause }),
      ),
    );

  const directories: Array<string> = [];
  for (const entry of entries.sort()) {
    const directory = path.join("packages", entry);
    const manifest = path.join(root, directory, "package.json");
    const exists = yield* fs
      .exists(manifest)
      .pipe(
        Effect.mapError(
          (cause) => new PublishError({ message: `Could not inspect ${manifest}`, cause }),
        ),
      );
    if (exists) {
      directories.push(directory);
    }
  }

  if (directories.length === 0) {
    return yield* new PublishError({
      message: `No package manifests found under ${packagesDirectory}.`,
    });
  }

  const scaffold = directories.filter(
    (directory) => path.basename(directory) === "create-arona-app",
  );
  const libraries = directories.filter(
    (directory) => path.basename(directory) !== "create-arona-app",
  );
  const ordered = [...libraries, ...scaffold];
  const failed: Array<string> = [];

  for (const directory of ordered) {
    const published = yield* publishPackage(directory, tag, root);
    if (!published) {
      failed.push(directory);
    }
  }

  if (failed.length > 0) {
    return yield* new PublishError({
      message: `Failed to publish after ${RETRIES + 1} attempts: ${failed.join(", ")}`,
    });
  }

  yield* Console.log(`Published ${ordered.length} packages with tag ${tag}.`);
});

const tag = Argument.String("tag").pipe(
  Argument.withSchema(Schema.NonEmptyString),
  Argument.withDescription("npm dist-tag, for example nightly or latest"),
);

const command = Command.make("publish", { tag }, ({ tag }) => publish(tag)).pipe(
  Command.withDescription("Publish every package with two retries"),
);

const cliVersion = "0.0.0";

NodeRuntime.runMain(
  Command.run(command, { version: cliVersion }).pipe(Effect.provide(NodeServices.layer)),
);
