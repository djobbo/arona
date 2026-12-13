import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { auditWorkspace, formatFindings, loadWorkspace } from "./package-contract.ts";

class ReleaseError extends Schema.TaggedError<ReleaseError, { readonly brand: unique symbol }>()(
  "ReleaseError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const PackageManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
});

const ReleaseVersion = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d+\.\d+\.\d+$/, {
      message: "Expected a stable version such as 0.0.2",
    }),
  ),
);

const readManifest = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError((cause) => new ReleaseError({ message: `Could not read ${file}`, cause })),
    );
  return yield* Schema.decodeEffect(Schema.fromJsonString(PackageManifest))(text).pipe(
    Effect.mapError(
      (cause) => new ReleaseError({ message: `Invalid package manifest: ${file}`, cause }),
    ),
  );
});

const commandText = (command: string, args: ReadonlyArray<string>): string =>
  [command, ...args].join(" ");

const run = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string; readonly inherit?: boolean } = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = ChildProcess.make(command, args, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    stdin: options.inherit === true ? "inherit" : "ignore",
    stdout: options.inherit === true ? "inherit" : "pipe",
    stderr: options.inherit === true ? "inherit" : "pipe",
  });

  if (options.inherit === true) {
    const code = yield* spawner
      .exitCode(child)
      .pipe(
        Effect.mapError(
          (cause) =>
            new ReleaseError({ message: `Could not run ${commandText(command, args)}`, cause }),
        ),
      );
    if (code !== ChildProcessSpawner.ExitCode(0)) {
      return yield* new ReleaseError({
        message: `${commandText(command, args)} exited with ${code}`,
      });
    }
    return "";
  }

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner
        .spawn(child)
        .pipe(
          Effect.mapError(
            (cause) =>
              new ReleaseError({ message: `Could not run ${commandText(command, args)}`, cause }),
          ),
        );
      const output = yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.mapError(
          (cause) =>
            new ReleaseError({ message: `Could not read ${commandText(command, args)}`, cause }),
        ),
      );
      const code = yield* handle.exitCode.pipe(
        Effect.mapError(
          (cause) =>
            new ReleaseError({
              message: `Could not wait for ${commandText(command, args)}`,
              cause,
            }),
        ),
      );
      if (code !== ChildProcessSpawner.ExitCode(0)) {
        return yield* new ReleaseError({
          message: `${commandText(command, args)} exited with ${code}\n${output.trim()}`,
        });
      }
      return output.trim();
    }),
  );
});

const mutate = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
  dryRun: boolean,
) {
  const line = commandText(command, args);
  yield* Console.log(dryRun ? `[dry-run] ${line}` : `$ ${line}`);
  if (!dryRun) {
    yield* run(command, args, { cwd, inherit: true });
  }
});

const parseVersion = (value: string): readonly [number, number, number] => {
  const [major = 0, minor = 0, patch = 0] = value.split(".").map(Number);
  return [major, minor, patch];
};

const isGreater = (next: string, current: string): boolean => {
  const [nextMajor, nextMinor, nextPatch] = parseVersion(next);
  const [major, minor, patch] = parseVersion(current);
  if (nextMajor !== major) return nextMajor > major;
  if (nextMinor !== minor) return nextMinor > minor;
  return nextPatch > patch;
};

const release = Effect.fnUntraced(function* (targetVersion: string, dryRun: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path
    .fromFileUrl(new URL("..", import.meta.url))
    .pipe(
      Effect.mapError(
        (cause) => new ReleaseError({ message: "Could not resolve the repository root.", cause }),
      ),
    );

  const branch = (yield* run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root })).trim();
  if (branch !== "main") {
    return yield* new ReleaseError({
      message: `Release from main, not ${branch}.`,
    });
  }

  const dirty = (yield* run("git", ["status", "--porcelain"], { cwd: root })).trim();
  if (dirty !== "") {
    return yield* new ReleaseError({
      message: `Working tree is not clean:\n${dirty}`,
    });
  }

  yield* run("git", ["fetch", "origin", "main", "--tags"], { cwd: root });
  const behind = (yield* run("git", ["rev-list", "--count", "HEAD..origin/main"], {
    cwd: root,
  })).trim();
  if (behind !== "0") {
    return yield* new ReleaseError({
      message: `main is ${behind} commit(s) behind origin/main. Pull first.`,
    });
  }

  const tag = `v${targetVersion}`;
  const existingTag = (yield* run("git", ["tag", "--list", tag], { cwd: root })).trim();
  if (existingTag !== "") {
    return yield* new ReleaseError({ message: `Tag ${tag} already exists.` });
  }

  const packagesDirectory = path.join(root, "packages");
  const entries = yield* fs
    .readDirectory(packagesDirectory)
    .pipe(
      Effect.mapError(
        (cause) => new ReleaseError({ message: `Could not read ${packagesDirectory}`, cause }),
      ),
    );
  const packageManifests: Array<string> = [];
  for (const entry of entries.sort()) {
    const relative = path.join("packages", entry, "package.json");
    const exists = yield* fs
      .exists(path.join(root, relative))
      .pipe(
        Effect.mapError(
          (cause) => new ReleaseError({ message: `Could not inspect ${relative}`, cause }),
        ),
      );
    if (exists) {
      packageManifests.push(relative);
    }
  }

  if (packageManifests.length === 0) {
    return yield* new ReleaseError({
      message: "No package manifests found under packages/.",
    });
  }

  const rootManifest = yield* readManifest(path.join(root, "package.json"));
  const manifests = yield* Effect.forEach(packageManifests, (file) =>
    readManifest(path.join(root, file)).pipe(Effect.map((manifest) => ({ file, manifest }))),
  );

  const versions = new Set([
    rootManifest.version,
    ...manifests.map(({ manifest }) => manifest.version),
  ]);
  if (versions.size !== 1) {
    const details = [
      `package.json: ${rootManifest.version}`,
      ...manifests.map(({ file, manifest }) => `${file}: ${manifest.version}`),
    ].join("\n");
    return yield* new ReleaseError({
      message: `Package versions have drifted:\n${details}`,
    });
  }

  const currentVersion = rootManifest.version;
  if (!Schema.is(ReleaseVersion)(currentVersion)) {
    return yield* new ReleaseError({
      message: `Current version ${currentVersion} is not stable.`,
    });
  }
  if (!isGreater(targetVersion, currentVersion)) {
    return yield* new ReleaseError({
      message: `Target ${targetVersion} must be greater than ${currentVersion}.`,
    });
  }

  yield* Console.log(`Releasing ${currentVersion} -> ${targetVersion}`);

  // A tag is immutable once pushed. Run the same contract the publish script
  // enforces before creating one.
  const workspace = yield* loadWorkspace(root);
  const findings = auditWorkspace(workspace.packages, workspace.rootVersion);
  if (findings.length > 0) {
    return yield* new ReleaseError({
      message: `The package contract failed:\n${formatFindings(findings)}`,
    });
  }

  yield* Console.log("Bumping package.json");
  yield* mutate(
    "vp",
    ["pm", "version", targetVersion, "--", "--no-git-tag-version", "--no-git-checks"],
    root,
    dryRun,
  );
  for (const { file } of manifests) {
    yield* Console.log(`Bumping ${file}`);
    yield* mutate(
      "vp",
      ["pm", "version", targetVersion, "--", "--no-git-tag-version", "--no-git-checks"],
      path.dirname(path.join(root, file)),
      dryRun,
    );
  }

  yield* mutate("git", ["add", "package.json", ...packageManifests], root, dryRun);
  yield* mutate("git", ["commit", "-m", `Release ${tag}`], root, dryRun);
  yield* mutate("git", ["push", "origin", "main"], root, dryRun);
  yield* mutate("git", ["tag", tag], root, dryRun);
  yield* mutate("git", ["push", "origin", tag], root, dryRun);

  yield* Console.log(
    dryRun ? "Dry run complete." : `Released ${tag}. The Release workflow will publish it.`,
  );
});

const version = Argument.String("version").pipe(
  Argument.withSchema(ReleaseVersion),
  Argument.withDescription("Stable version to release, without the v prefix"),
);

const dryRun = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Print the commands without committing, tagging, or pushing"),
  Flag.withDefault(false),
);

const command = Command.make("release", { version, dryRun }, ({ version, dryRun }) =>
  release(version, dryRun),
).pipe(Command.withDescription("Bump, commit, push, and tag a stable release"));

const cliVersion = "0.0.0";

NodeRuntime.runMain(
  Command.run(command, { version: cliVersion }).pipe(Effect.provide(NodeServices.layer)),
);
