import dotenv from "dotenv";
import { Effect, FileSystem, Path, Schema } from "effect";

export type Platform = "discord" | "slack" | "both" | "none";

export type PackageManagerName = "npm" | "pnpm" | "yarn" | "bun";

export const PackageManagerNameSchema = Schema.Literals(["npm", "pnpm", "yarn", "bun"]);

export const PackageJsonSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  private: Schema.optional(Schema.Boolean),
  packageManager: Schema.optional(Schema.String),
  module: Schema.optional(Schema.String),
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export type PackageJson = Schema.Schema.Type<typeof PackageJsonSchema>;

export interface PackageManager {
  readonly name: PackageManagerName;
  /** Human-readable install command for printed next steps. */
  readonly install: string;
  /** The argv for one install. */
  readonly installArgv: ReadonlyArray<string>;
  /** The argv for running a script, forwarding extra arguments. */
  run(script: string, args?: ReadonlyArray<string>): ReadonlyArray<string>;
  /** The argv for running a locally installed binary. */
  exec(binary: string, args?: ReadonlyArray<string>): ReadonlyArray<string>;
}

const managers: Readonly<Record<PackageManagerName, PackageManager>> = {
  npm: {
    name: "npm",
    install: "npm install",
    installArgv: ["npm", "install"],
    run: (script, args = []) => ["npm", "run", script, "--", ...args],
    exec: (binary, args = []) => ["npx", "--no-install", binary, ...args],
  },
  pnpm: {
    name: "pnpm",
    install: "pnpm install",
    installArgv: ["pnpm", "install"],
    run: (script, args = []) => ["pnpm", "run", script, "--", ...args],
    exec: (binary, args = []) => ["pnpm", "exec", binary, ...args],
  },
  yarn: {
    name: "yarn",
    install: "yarn install",
    installArgv: ["yarn", "install"],
    run: (script, args = []) => ["yarn", script, ...args],
    exec: (binary, args = []) => ["yarn", binary, ...args],
  },
  bun: {
    name: "bun",
    install: "bun install",
    installArgv: ["bun", "install"],
    run: (script, args = []) => ["bun", "run", script, ...args],
    exec: (binary, args = []) => ["bunx", "--no-install", binary, ...args],
  },
};

export const managerFor = (name: PackageManagerName): PackageManager => managers[name];

/** Detects the package manager from the manifest, lockfiles, or npm's user agent. */
export const detectPackageManager = Effect.fnUntraced(function* (
  root: string,
  manifest: PackageJson | null = null,
  userAgent: string = process.env["npm_config_user_agent"] ?? "",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const declared = manifest?.packageManager?.split("@")[0];
  if (declared === "npm" || declared === "pnpm" || declared === "yarn" || declared === "bun") {
    return managers[declared];
  }

  const has = (file: string) => fs.exists(path.join(root, file));
  if (yield* has("pnpm-lock.yaml")) return managers.pnpm;
  if (yield* has("yarn.lock")) return managers.yarn;
  if ((yield* has("bun.lockb")) || (yield* has("bun.lock"))) return managers.bun;
  if (yield* has("package-lock.json")) return managers.npm;

  if (userAgent.includes("bun")) return managers.bun;
  if (userAgent.includes("pnpm")) return managers.pnpm;
  if (userAgent.includes("yarn")) return managers.yarn;
  return managers.npm;
});

const dependencyNames = (manifest: PackageJson | null): ReadonlyArray<string> => [
  ...Object.keys(manifest?.dependencies ?? {}),
  ...Object.keys(manifest?.devDependencies ?? {}),
];

/** Which Arona platform a project installs. */
export const detectPlatform = (manifest: PackageJson | null): Platform => {
  const names = dependencyNames(manifest);
  const discord = names.includes("@arona/platform-discord");
  const slack = names.includes("@arona/platform-slack");
  if (discord && slack) return "both";
  if (discord) return "discord";
  if (slack) return "slack";
  return "none";
};

/** The Arona packages a project declares, for version-drift checks. */
export const aronaDependencyVersions = (
  manifest: PackageJson | null,
): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const section of [manifest?.dependencies, manifest?.devDependencies]) {
    for (const [name, spec] of Object.entries(section ?? {})) {
      if (name.startsWith("@arona/")) out[name] = spec;
    }
  }
  return out;
};

/**
 * Parses a `.env` file the way dotenv loads it, without overriding the real
 * process environment.
 */
export const parseEnvFile = (content: string): Record<string, string> => dotenv.parse(content);

/** Reads a file, returning `undefined` when it does not exist. */
export const readIfPresent = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined;
});

export interface ProjectInfo {
  readonly root: string;
  readonly manifest: PackageJson | null;
  readonly manifestPath: string;
  readonly manager: PackageManager;
  readonly platform: Platform;
  readonly hasViteConfig: boolean;
  readonly hasAlchemyConfig: boolean;
  readonly hasWranglerConfig: boolean;
  readonly envExampleKeys: ReadonlyArray<string>;
}

/** Collects the files and values every command needs, without failing on absence. */
export const inspectProject = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifestPath = path.join(root, "package.json");
  const raw = yield* readIfPresent(manifestPath);
  const manifest =
    raw === undefined
      ? null
      : yield* Schema.decodeEffect(Schema.fromJsonString(PackageJsonSchema))(raw).pipe(
          Effect.orElseSucceed(() => null),
        );

  const envExample = yield* readIfPresent(path.join(root, ".env.example"));
  const exists = (file: string) => fs.exists(path.join(root, file));

  return {
    root,
    manifest,
    manifestPath,
    manager: yield* detectPackageManager(root, manifest),
    platform: detectPlatform(manifest),
    hasViteConfig:
      (yield* exists("vite.config.ts")) ||
      (yield* exists("vite.config.mts")) ||
      (yield* exists("vite.config.js")),
    hasAlchemyConfig: (yield* exists("alchemy.run.ts")) || (yield* exists("alchemy.run.js")),
    hasWranglerConfig:
      (yield* exists("wrangler.toml")) ||
      (yield* exists("wrangler.jsonc")) ||
      (yield* exists("wrangler.json")),
    envExampleKeys: envExample === undefined ? [] : Object.keys(parseEnvFile(envExample)),
  } satisfies ProjectInfo;
});

export interface NodeVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

/** Parses `v24.11.0` or `24.11.0`. */
export const parseNodeVersion = (value: string): NodeVersion => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(value);
  if (match === null) return { major: 0, minor: 0, patch: 0 };
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
};

const compareVersions = (a: NodeVersion, b: NodeVersion): number =>
  a.major - b.major || a.minor - b.minor || a.patch - b.patch;

const satisfiesClause = (version: NodeVersion, rawClause: string): boolean => {
  const clause = rawClause.trim();
  if (clause === "" || clause === "*") return true;

  if (clause.startsWith(">=")) return compareVersions(version, parseNodeVersion(clause)) >= 0;
  if (clause.startsWith("<=")) return compareVersions(version, parseNodeVersion(clause)) <= 0;
  if (clause.startsWith(">")) return compareVersions(version, parseNodeVersion(clause)) > 0;
  if (clause.startsWith("<")) return compareVersions(version, parseNodeVersion(clause)) < 0;

  if (clause.startsWith("^")) {
    const floor = parseNodeVersion(clause);
    return version.major === floor.major && compareVersions(version, floor) >= 0;
  }
  if (clause.startsWith("~")) {
    const floor = parseNodeVersion(clause);
    return (
      version.major === floor.major &&
      version.minor === floor.minor &&
      compareVersions(version, floor) >= 0
    );
  }
  return compareVersions(version, parseNodeVersion(clause)) === 0;
};

/** Checks a node version against an `engines.node` range such as `^22.18.0 || >=24`. */
export const satisfiesEngines = (version: string, range: string): boolean => {
  const parsed = parseNodeVersion(version);
  return range
    .split("||")
    .map((clause) => clause.trim())
    .filter((clause) => clause !== "")
    .some((clause) => satisfiesClause(parsed, clause));
};

/** Resolves the project root from a `--cwd` value. */
export const projectRoot = Effect.fnUntraced(function* (cwd: string | undefined) {
  const path = yield* Path.Path;
  return path.resolve(cwd ?? process.cwd());
});
