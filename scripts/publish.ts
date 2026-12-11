import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Duration, Effect, FileSystem, Path, Result, Schedule, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

class PublishError extends Schema.TaggedError<PublishError, { readonly brand: unique symbol }>()(
  "PublishError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const PackageManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
});

const readManifest = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError((cause) => new PublishError({ message: `Could not read ${file}`, cause })),
    );
  return yield* Schema.decodeEffect(Schema.fromJsonString(PackageManifest))(text).pipe(
    Effect.mapError(
      (cause) => new PublishError({ message: `Invalid package manifest: ${file}`, cause }),
    ),
  );
});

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

const runExitCode = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, {
        cwd,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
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
  return code === ChildProcessSpawner.ExitCode(0);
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

const publish = Effect.fnUntraced(function* (tag: string, skipExisting: boolean) {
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

  const packages: Array<{
    readonly directory: string;
    readonly name: string;
    readonly version: string;
  }> = [];
  for (const entry of entries.sort()) {
    const directory = path.join("packages", entry);
    const manifestPath = path.join(root, directory, "package.json");
    const exists = yield* fs
      .exists(manifestPath)
      .pipe(
        Effect.mapError(
          (cause) => new PublishError({ message: `Could not inspect ${manifestPath}`, cause }),
        ),
      );
    if (exists) {
      const manifest = yield* readManifest(manifestPath);
      packages.push({ directory, ...manifest });
    }
  }

  if (packages.length === 0) {
    return yield* new PublishError({
      message: `No package manifests found under ${packagesDirectory}.`,
    });
  }

  const libraries = packages.filter((pkg) => {
    const directory = path.basename(pkg.directory);
    return directory !== "cli" && directory !== "create-arona-app";
  });
  // The CLI ships last among the real code packages; the compatibility
  // `create-arona-app` shim depends on it, so it ships after the CLI.
  const cli = packages.filter((pkg) => path.basename(pkg.directory) === "cli");
  const scaffoldAlias = packages.filter(
    (pkg) => path.basename(pkg.directory) === "create-arona-app",
  );
  const ordered = [...libraries, ...cli, ...scaffoldAlias];
  const failed: Array<string> = [];
  let skipped = 0;

  for (const pkg of ordered) {
    if (skipExisting) {
      const exists = yield* runExitCode(
        "vp",
        ["pm", "view", `${pkg.name}@${pkg.version}`, "version"],
        root,
      );
      if (exists) {
        skipped += 1;
        yield* Console.log(`Skipping ${pkg.name}@${pkg.version} (already published)`);
        continue;
      }
    }

    const published = yield* publishPackage(pkg.directory, tag, root);
    if (!published) {
      failed.push(pkg.directory);
    }
  }

  if (failed.length > 0) {
    return yield* new PublishError({
      message: `Failed to publish after ${RETRIES + 1} attempts: ${failed.join(", ")}`,
    });
  }

  yield* Console.log(
    `Published ${ordered.length - skipped} packages with tag ${tag} (${skipped} skipped).`,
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

const command = Command.make("publish", { tag, skipExisting }, ({ tag, skipExisting }) =>
  publish(tag, skipExisting),
).pipe(Command.withDescription("Publish every package with two retries"));

const cliVersion = "0.0.0";

NodeRuntime.runMain(
  Command.run(command, { version: cliVersion }).pipe(Effect.provide(NodeServices.layer)),
);
