import fs from "fs";
import path from "path";

export type Platform = "discord" | "slack" | "both" | "none";

export type PackageManagerName = "npm" | "pnpm" | "yarn" | "bun";

export interface PackageJson {
  readonly name?: string | undefined;
  readonly version?: string | undefined;
  readonly private?: boolean | undefined;
  readonly packageManager?: string | undefined;
  readonly scripts?: Readonly<Record<string, string>> | undefined;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly devDependencies?: Readonly<Record<string, string>> | undefined;
  readonly [key: string]: unknown;
}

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

/** Detects the package manager from the manifest, lockfiles, or npm's user agent. */
export const detectPackageManager = (
  root: string,
  manifest: PackageJson | null = null,
  userAgent: string = process.env["npm_config_user_agent"] ?? "",
): PackageManager => {
  const declared = manifest?.packageManager?.split("@")[0];
  if (declared === "npm" || declared === "pnpm" || declared === "yarn" || declared === "bun") {
    return managers[declared];
  }

  if (fs.existsSync(path.join(root, "pnpm-lock.yaml"))) return managers.pnpm;
  if (fs.existsSync(path.join(root, "yarn.lock"))) return managers.yarn;
  if (fs.existsSync(path.join(root, "bun.lockb")) || fs.existsSync(path.join(root, "bun.lock"))) {
    return managers.bun;
  }
  if (fs.existsSync(path.join(root, "package-lock.json"))) return managers.npm;

  if (userAgent.includes("bun")) return managers.bun;
  if (userAgent.includes("pnpm")) return managers.pnpm;
  if (userAgent.includes("yarn")) return managers.yarn;
  return managers.npm;
};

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
export const parseEnvFile = (content: string): Record<string, string> => {
  const values: Record<string, string> = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice(7).trim() : line;
    const equals = withoutExport.indexOf("=");
    if (equals <= 0) continue;
    const key = withoutExport.slice(0, equals).trim();
    let value = withoutExport.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(" #");
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    values[key] = value;
  }
  return values;
};

/** Reads a file, returning `undefined` when it does not exist. */
export const readIfPresent = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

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
export const inspectProject = (root: string): ProjectInfo => {
  const manifestPath = path.join(root, "package.json");
  const raw = readIfPresent(manifestPath);
  let manifest: PackageJson | null = null;
  if (raw !== undefined) {
    try {
      manifest = JSON.parse(raw) as PackageJson;
    } catch {
      manifest = null;
    }
  }

  const envExample = readIfPresent(path.join(root, ".env.example"));

  return {
    root,
    manifest,
    manifestPath,
    manager: detectPackageManager(root, manifest),
    platform: detectPlatform(manifest),
    hasViteConfig: ["vite.config.ts", "vite.config.mts", "vite.config.js"].some((file) =>
      fs.existsSync(path.join(root, file)),
    ),
    hasAlchemyConfig: ["alchemy.run.ts", "alchemy.run.js"].some((file) =>
      fs.existsSync(path.join(root, file)),
    ),
    hasWranglerConfig: ["wrangler.toml", "wrangler.jsonc", "wrangler.json"].some((file) =>
      fs.existsSync(path.join(root, file)),
    ),
    envExampleKeys: envExample === undefined ? [] : Object.keys(parseEnvFile(envExample)),
  };
};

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
export const projectRoot = (cwd: string | undefined): string => path.resolve(cwd ?? process.cwd());
