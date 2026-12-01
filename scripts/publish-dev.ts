#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";

const PLACEHOLDER_VERSIONS = new Set(["0.0.0-dev", "workspace:0.0.0-dev", "workspace:*"]);

const readCatalogVersions = (): Readonly<Record<string, string>> => {
  try {
    const yaml = readFileSync(join(process.cwd(), "pnpm-workspace.yaml"), "utf8");
    const versions: Record<string, string> = {};
    let inCatalog = false;
    for (const line of yaml.split("\n")) {
      if (/^catalog:\s*$/.test(line)) {
        inCatalog = true;
        continue;
      }
      if (!inCatalog) continue;
      if (/^\S/.test(line)) break;
      const match = /^\s+["']?([^"':]+)["']?:\s*(.+?)\s*$/.exec(line);
      if (match?.[1] !== undefined && match[2] !== undefined) {
        versions[match[1]] = match[2];
      }
    }
    return versions;
  } catch {
    return {};
  }
};

const CATALOG_VERSIONS = readCatalogVersions();

class PublishDevError extends Schema.TaggedError<
  PublishDevError,
  { readonly brand: unique symbol }
>()("PublishDevError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const run = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly capture?: boolean; readonly cwd?: string } = {},
): string =>
  execFileSync(command, args, {
    cwd: options.cwd ?? process.cwd(),
    encoding: "utf8",
    stdio: options.capture === true ? ["ignore", "pipe", "ignore"] : "inherit",
  }).trim();

const rewriteDependencies = (
  dependencies: Readonly<Record<string, string>> | undefined,
  devVersion: string,
): Record<string, string> | undefined => {
  if (dependencies === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(dependencies).map(([name, version]) => {
      if (version === "catalog:") return [name, CATALOG_VERSIONS[name] ?? version];
      if (PLACEHOLDER_VERSIONS.has(version) || version.startsWith("workspace:")) {
        return [name, devVersion];
      }
      return [name, version];
    }),
  );
};

const publishDevCommand = Command.make(
  "publish-dev",
  {
    packageName: Argument.String("package-name").pipe(
      Argument.withDescription("Package name to publish"),
    ),
    packageFolder: Argument.String("folder").pipe(
      Argument.withDescription("Folder containing the package"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Build and pack without publishing"),
      Flag.withDefault(false),
    ),
  },
  ({ dryRun, packageFolder, packageName }) =>
    Effect.gen(function* () {
      const rootPackage = yield* Effect.try({
        try: () => JSON.parse(readFileSync("package.json", "utf8")) as { readonly version: string },
        catch: (cause) =>
          new PublishDevError({ message: "Could not read the root package.json", cause }),
      });
      const packageJsonPath = join(packageFolder, "package.json");
      const originalPackageJson = yield* Effect.try({
        try: () => readFileSync(packageJsonPath, "utf8"),
        catch: (cause) =>
          new PublishDevError({ message: `Could not read ${packageJsonPath}`, cause }),
      });

      const gitHash = yield* Effect.try({
        try: () => run("git", ["rev-parse", "--short", "HEAD"], { capture: true }),
        catch: (cause) =>
          new PublishDevError({ message: "Could not read the current git commit", cause }),
      });
      const devVersion = `${rootPackage.version}-dev.${gitHash}`;

      const previousDevVersion = yield* Effect.try({
        try: () => run("npm", ["view", `${packageName}@dev`, "version"], { capture: true }),
        catch: () => undefined,
      });
      if (previousDevVersion !== undefined && previousDevVersion.split(".").at(-1) === gitHash) {
        yield* Effect.log(`No new version for ${packageName}; skipping ${devVersion}.`);
        return;
      }

      const restore = yield* Effect.sync(() => () => {
        writeFileSync(packageJsonPath, originalPackageJson);
      });

      return yield* Effect.gen(function* () {
        yield* Effect.log(`🔨 Building ${packageName}@${devVersion}`);
        yield* Effect.try({
          try: () => {
            run("pnpm", ["install", "--frozen-lockfile"]);
            run("pnpm", ["--filter", packageName, "build"]);
          },
          catch: (cause) =>
            new PublishDevError({ message: `Could not build ${packageName}`, cause }),
        });

        if (!dryRun) {
          const packageJson = yield* Effect.try({
            try: () =>
              JSON.parse(originalPackageJson) as {
                version: string;
                dependencies?: Record<string, string>;
                devDependencies?: Record<string, string>;
              },
            catch: (cause) =>
              new PublishDevError({ message: `Could not parse ${packageJsonPath}`, cause }),
          });
          packageJson.version = devVersion;
          packageJson.dependencies = rewriteDependencies(packageJson.dependencies, devVersion);
          packageJson.devDependencies = rewriteDependencies(
            packageJson.devDependencies,
            devVersion,
          );
          yield* Effect.sync(() => {
            writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, "\t")}\n`);
          });
        }

        yield* Effect.log(
          dryRun
            ? `🧪 Dry run: would publish ${packageName}@${devVersion}`
            : `🚀 Publishing ${packageName}@${devVersion}`,
        );
        yield* Effect.try({
          try: () =>
            run(
              "npm",
              dryRun
                ? ["publish", "--dry-run", "--tag", "dev", "--access", "public"]
                : ["publish", "--tag", "dev", "--access", "public"],
              { cwd: packageFolder },
            ),
          catch: (cause) =>
            new PublishDevError({ message: `Could not publish ${packageName}`, cause }),
        });
        yield* Effect.log(`✅ ${packageName}@${devVersion} published`);
      }).pipe(Effect.ensuring(Effect.sync(restore)));
    }),
).pipe(Command.withDescription("Build and publish a dev-tagged package"));

const program = Command.run(publishDevCommand, { version: "0.0.0-dev" });

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
