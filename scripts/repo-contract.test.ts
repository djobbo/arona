import { NodeFileSystem, NodePath, NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import {
  auditWorkspace,
  buildEntriesOf,
  declaredPaths,
  formatFindings,
  generatedPathsOf,
} from "./package-contract.ts";
import type { PackageInput, PackageManifest as Manifest } from "./package-contract.ts";
import { publishPlan } from "./publish-plan.ts";

/**
 * Repo law as executable checks. Each block replaces prose that used to live in
 * AGENTS.md and docs/notes: if a rule can be read from the tree, it belongs
 * here, and the prose can stay short.
 */

const textExtensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
  ".md",
  ".mdx",
  ".sql",
  ".toml",
  ".css",
  ".example",
  ".gitignore",
]);

interface Snapshot {
  readonly files: ReadonlySet<string>;
  readonly contents: ReadonlyMap<string, string>;
  readonly directories: ReadonlyMap<string, ReadonlyArray<FileSystem.DirectoryEntry>>;
}

let snapshot: Snapshot;

beforeAll(() =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const files = new Set<string>();
    const contents = new Map<string, string>();
    const directories = new Map<string, ReadonlyArray<FileSystem.DirectoryEntry>>();
    const skipped = new Set(["node_modules", "dist", ".git", ".tmp", ".astro"]);

    const load = (directory: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const entries = yield* fs
          .readDirectoryEntries(directory)
          .pipe(Effect.orElseSucceed(() => []));
        directories.set(directory, entries);
        for (const entry of entries) {
          const absolute = `${directory}/${entry.name}`;
          if (entry.type === "Directory") {
            if (skipped.has(entry.name)) continue;
            yield* load(absolute);
            continue;
          }
          files.add(absolute);
          const extension = entry.name.includes(".")
            ? entry.name.slice(entry.name.lastIndexOf("."))
            : "";
          if (textExtensions.has(extension) || entry.name.startsWith(".env")) {
            const content = yield* fs.readFileString(absolute).pipe(Effect.orElseSucceed(() => ""));
            contents.set(absolute, content);
          }
        }
      });

    const path = yield* Path.Path;
    const root = path.resolve(import.meta.dirname, "..");
    yield* load(root);
    return { files, contents, directories };
  }).pipe(
    Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
    Effect.tap((value) =>
      Effect.sync(() => {
        snapshot = value;
      }),
    ),
  ),
);

const root = Effect.runSync(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.resolve(import.meta.dirname, "..");
  }).pipe(Effect.provide(NodePath.layer)),
);
const absolute = (file: string) => `${root}/${file}`;
const read = (file: string) => snapshot.contents.get(absolute(file)) ?? "";
const readJson = <A>(file: string): A => JSON.parse(read(file)) as A;
const exists = (file: string) =>
  snapshot.files.has(absolute(file)) || snapshot.directories.has(absolute(file));
const readdir = (directory: string) =>
  (snapshot.directories.get(absolute(directory)) ?? []).map((entry) => entry.name);
const path = { join: (...parts: string[]) => parts.join("/") };
const skippedDirectories = new Set(["node_modules", "dist", "templates", ".tmp", ".astro"]);

const walk = (directory: string, accept: (file: string) => boolean): Array<string> => {
  if (!exists(directory)) return [];
  return (snapshot.directories.get(absolute(directory)) ?? []).flatMap((entry) => {
    if (entry.type === "Directory" && skippedDirectories.has(entry.name)) return [];
    const child = `${directory}/${entry.name}`;
    if (entry.type === "Directory") return walk(child, accept);
    return accept(child) ? [child] : [];
  });
};
const sourceFiles = (packagePath: string) =>
  walk(packagePath, (file) => /\.(ts|tsx)$/.test(file) && !/\.(test|spec)\.(ts|tsx)$/.test(file));

const workspacePackages = () =>
  ["packages", ...readdir("packages").map((name) => `packages/${name}`)]
    .filter((path) => exists(`${path}/package.json`))
    .map((path) => ({ path, manifest: readJson<Manifest>(`${path}/package.json`) }));

interface PackageManifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, string>>;
}

/** The top-level `catalog:` map in pnpm-workspace.yaml. */
const catalog = (): Record<string, string> => {
  const lines = read("pnpm-workspace.yaml").split("\n");
  const start = lines.findIndex((line) => line === "catalog:");
  expect(start, "pnpm-workspace.yaml has a catalog").toBeGreaterThanOrEqual(0);
  const entries: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const match = /^ {2}([^:#]+): (.+)$/.exec(line);
    if (match?.[1] && match[2]) entries[match[1].trim().replace(/^"|"$/g, "")] = match[2].trim();
  }
  return entries;
};

const patchedDependencies = (): Record<string, string> => {
  const lines = read("pnpm-workspace.yaml").split("\n");
  const start = lines.findIndex((line) => line === "patchedDependencies:");
  if (start < 0) return {};
  const entries: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const match = /^ {2}(.+): (.+)$/.exec(line);
    if (match?.[1] && match[2]) entries[match[1].trim().replace(/^"|"$/g, "")] = match[2].trim();
  }
  return entries;
};

const packageRoot = (specifier: string): string => {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]!;
};

const ignoredByDirective = (source: string, trait: string) =>
  new RegExp(`^// traits-ignore-file ${trait}: .+`, "m").test(source);

describe("toolchain contract", () => {
  it("keeps one pinned toolchain and no duplicate runner", () => {
    const manifest = readJson<{
      packageManager?: string;
      scripts?: Record<string, string>;
      devEngines?: {
        packageManager?: { name?: string; version?: string; onFail?: string };
        runtime?: { name?: string; onFail?: string };
      };
      engines?: { node?: string };
    }>("package.json");

    expect(manifest.packageManager).toBeUndefined();
    expect(manifest.devEngines?.packageManager).toMatchObject({
      name: "pnpm",
      onFail: "error",
    });
    expect(manifest.devEngines?.packageManager?.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.devEngines?.runtime).toMatchObject({ name: "node", onFail: "error" });
    expect(manifest.engines?.node).toMatch(/\^?\d+/);

    const forbidden = ["turbo", "turborepo", "tsrs", "lefthook", "@typeonce/effect-machine"];
    const examples = readdir("examples")
      .map((name) => `examples/${name}/package.json`)
      .filter(exists);
    const manifests = [
      "package.json",
      ...workspacePackages().map((p) => `${p.path}/package.json`),
      ...examples,
    ];
    for (const path of manifests) {
      const parsed = readJson<Manifest>(path);
      const declared = {
        ...parsed.dependencies,
        ...parsed.peerDependencies,
        ...parsed.devDependencies,
      };
      for (const name of forbidden)
        expect(declared, `${path} must not depend on ${name}`).not.toHaveProperty(name);
    }
  });

  it("runs scripts, installs, and binaries through vite-plus", () => {
    const manifests: Array<{ path: string; scripts: Record<string, string> }> = [
      { path: "package.json", scripts: readJson<Manifest>("package.json").scripts ?? {} },
      ...workspacePackages().map((p) => ({ path: p.path, scripts: p.manifest.scripts ?? {} })),
    ];
    for (const { path, scripts } of manifests) {
      for (const [name, command] of Object.entries(scripts)) {
        const first = command
          .trim()
          .split(/\s+/)
          .find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));
        expect(first, `${path}#${name} has a command`).toBeDefined();
        expect(
          ["vp", "vpr", "vpx", "effect-tsgo", "fallow"].includes(first ?? ""),
          `${path}#${name} must start with a repo runner, got ${first ?? ""}`,
        ).toBe(true);
        expect(command, `${path}#${name} must not shell out to raw pnpm/npm`).not.toMatch(
          /(^|\s)(pnpm|npm) (install|i|run|exec|add)\b/,
        );
      }
    }
  });

  it("keeps the CI gate on vite-plus and pins every action", () => {
    const workflows = walk(".github/workflows", (file) => /\.ya?ml$/.test(file));
    expect(workflows.length).toBeGreaterThan(0);
    for (const path of workflows) {
      const source = read(path);
      expect(source, `${path} must use setup-vp`).toContain("voidzero-dev/setup-vp@");
      expect(source, `${path} must not install pnpm directly`).not.toMatch(
        /pnpm\/action-setup|actions\/setup-node/,
      );
      for (const line of source.split("\n")) {
        const uses = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(line)?.[1];
        if (uses === undefined) continue;
        const ref = uses.slice(uses.lastIndexOf("@") + 1);
        expect(ref, `${uses} must pin an exact version or commit`).toMatch(
          /^(v\d+\.\d+\.\d+|[0-9a-f]{40})$/,
        );
      }
    }
    const gate = read(".github/workflows/code-qa.yml");
    for (const command of ["vpr check", "vpr test", "vpr build"]) {
      expect(gate, `CI must run ${command}`).toContain(command);
    }
  });
});

describe("release and strictness contract", () => {
  it("keeps Effect and its patched UI package on one release", () => {
    const pins = catalog();
    expect(pins["effect"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pins["@effect/platform-node"]).toBe(pins["effect"]);
    expect(pins["@effect/ui-devtools"]).toBe(pins["effect"]);
    expect(pins["xstate"]).toMatch(/^\d+\.\d+\.\d+-/);
    expect(pins["@xstate/effect"]).toMatch(/^\d+\.\d+\.\d+-/);

    const patches = patchedDependencies();
    const expected = [
      `effect@${pins["effect"]}`,
      `@effect/ui-devtools@${pins["@effect/ui-devtools"]}`,
    ];
    expect(Object.keys(patches).sort()).toEqual(expected.sort());
    for (const patch of Object.values(patches)) expect(exists(patch), `${patch} exists`).toBe(true);
  });

  it("does not weaken the lint, type, or experimental-API contract", () => {
    const lint = read("vite.config.ts");
    expect(lint).toContain("extends: [strict]");
    expect(lint).toContain('"effecttsgo/unstable-api-usage": "warn"');
    expect(lint).toContain('"effecttsgo/any-unknown-in-error-context": "error"');
    expect(lint).toMatch(/ignorePatterns: \[[^\]]*"\*\*\/\.agents\/\*\*"/);

    const types = read("tsconfig.base.json");
    for (const flag of [
      '"strict": true',
      '"exactOptionalPropertyTypes": true',
      '"noUncheckedIndexedAccess": true',
      '"noFallthroughCasesInSwitch": true',
    ]) {
      expect(types, `tsconfig.base.json keeps ${flag}`).toContain(flag);
    }
    expect(types).toContain('"allowedExperimentalApis": ["effect/ui", "@effect/ui-devtools"]');
  });
});

describe("package boundary contract", () => {
  it("keeps core free of platform, store, and provider imports", () => {
    const core = readJson<Manifest>("packages/core/package.json");
    for (const name of Object.keys(core.dependencies ?? {})) {
      expect(name, "@arona/core must not depend on platform/store packages").not.toMatch(
        /^@arona\/(platform|store)-/,
      );
    }
    for (const file of sourceFiles("packages/core/src")) {
      const source = read(file);
      expect(source, `${file} must not import a platform/store package`).not.toMatch(
        /from\s+["']@arona\/(platform|store)-/,
      );
      expect(source, `${file} must not import a provider SDK`).not.toMatch(
        /from\s+["'](dfx|@slack\/|discord\.js|@alchemy)/,
      );
    }
  });

  it("keeps the Cloudflare recipe in the deploy package", () => {
    for (const packagePath of [
      "packages",
      ...readdir("packages").map((name) => `packages/${name}`),
    ]) {
      for (const file of sourceFiles(`${packagePath}/src`)) {
        if (file.includes("deploy-cloudflare")) continue;
        expect(
          read(file),
          `${file} must not import alchemy outside the recipe package`,
        ).not.toMatch(/from\s+["'](@alchemy\.run\/|alchemy)/);
      }
    }
  });

  it("declares every runtime import in dependencies", () => {
    for (const { path, manifest } of workspacePackages()) {
      const declared = {
        ...manifest.dependencies,
        ...manifest.peerDependencies,
      };
      for (const file of sourceFiles(`${path}/src`)) {
        const source = read(file);
        for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
          const specifier = match[1]!;
          if (specifier.startsWith(".") || specifier.startsWith("node:")) continue;
          const name = packageRoot(specifier);
          expect(
            Object.keys(declared),
            `${file} imports ${name} but ${path}/package.json does not declare it in dependencies or peerDependencies`,
          ).toContain(name);
        }
      }
    }
  });
});

describe("package publishing contract", () => {
  const packageInput = (packagePath: string): PackageInput => {
    const manifest = readJson<Manifest>(`${packagePath}/package.json`);
    const existing = new Set<string>();
    for (const candidate of declaredPaths(manifest)) {
      if (exists(`${packagePath}/${candidate}`)) existing.add(candidate);
    }
    const readmePath = `${packagePath}/README.md`;
    const viteConfigPath = `${packagePath}/vite.config.ts`;
    const gitignorePath = `${packagePath}/.gitignore`;
    return {
      directory: packagePath,
      manifest,
      readme: exists(readmePath) ? read(readmePath) : undefined,
      buildEntries: exists(viteConfigPath) ? buildEntriesOf(read(viteConfigPath)) : [],
      existing,
      generated: generatedPathsOf(exists(gitignorePath) ? read(gitignorePath) : undefined),
    };
  };

  it("audits every packages/* manifest for name, version, exports, and publishability", () => {
    const packages = workspacePackages().map((pkg) => packageInput(pkg.path));
    expect(packages.length, "packages/* must declare manifests").toBeGreaterThan(0);
    const rootVersion = readJson<Manifest>("package.json").version;
    expect(formatFindings(auditWorkspace(packages, rootVersion))).toBe("");
  });

  it("ships every declared export from a pack entry", () => {
    for (const pkg of workspacePackages()) {
      const input = packageInput(pkg.path);
      if (input.manifest.exports === undefined) continue;
      expect(
        input.buildEntries.length,
        `${pkg.path} declares exports, so vite.config.ts must declare pack entries`,
      ).toBeGreaterThan(0);
    }
  });

  it("publishes every package after its workspace dependencies", () => {
    const packages = workspacePackages().map((pkg) => packageInput(pkg.path));
    const plan = publishPlan(
      packages.map((pkg) => ({
        directory: pkg.directory,
        name: pkg.manifest.name,
        version: pkg.manifest.version,
        dependencies: pkg.manifest.dependencies,
      })),
    );
    expect(plan.cycle, "packages must not form a dependency cycle").toEqual([]);
    expect(plan.order).toHaveLength(packages.length);
  });
});

describe("source policy contract", () => {
  const productionFiles = () => [
    ...readdir("packages").flatMap((name) => sourceFiles(`packages/${name}/src`)),
    ...readdir("examples").flatMap((name) => sourceFiles(`examples/${name}/src`)),
  ];

  it("has no type escape hatches in production source", () => {
    const escape = /\bas (any|unknown|never)\b|as unknown as/;
    const suppression = /@ts-(ignore|expect-error)/;
    for (const file of productionFiles()) {
      const source = read(file);
      const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      const match = escape.exec(code) ?? suppression.exec(source);
      if (match === null) continue;
      expect(
        ignoredByDirective(source, "no-type-escape-hatches"),
        `${file} uses ${match[0]} without a traits-ignore-file directive`,
      ).toBe(true);
    }
  });

  it("has no hand-written tagged-union discriminants in production source", () => {
    for (const file of productionFiles()) {
      const source = read(file);
      expect(source, `${file} declares a _tag literal; use a native tagged union`).not.toMatch(
        /_tag\s*:\s*["']/,
      );
      expect(source, `${file} discriminates on ._tag; use Match or a type guard`).not.toMatch(
        /\._tag\s*(===|!==|==|!=)/,
      );
    }
  });

  it("keeps production code Effect-native", () => {
    for (const file of productionFiles()) {
      const source = read(file);
      if (ignoredByDirective(source, "effect-native-apis-only")) continue;
      expect(source, `${file} uses async; compose with Effect`).not.toMatch(/(?<![\w.])async\b/);
      expect(source, `${file} uses await; compose with Effect`).not.toMatch(/(?<![\w.])await\b/);
      expect(source, `${file} exposes Promise; use Effect`).not.toMatch(/\bPromise</);
    }
  });

  it("hosts every lifecycle through @xstate/effect and tests it", () => {
    for (const file of walk("packages", (path) => path.endsWith(".ts"))) {
      const source = read(file);
      expect(source, `${file} must not bypass @xstate/effect with createActor`).not.toMatch(
        /\bcreateActor\(/,
      );
      expect(source, `${file} must not step a machine by hand`).not.toMatch(/\.toStep\(\)/);
      if (!source.includes("createMachine(")) continue;
      const directory = file.slice(0, file.lastIndexOf("/"));
      const tested = walk(directory, (path) => path.endsWith(".test.ts")).some((test) => {
        const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.ts$/, "");
        return read(test).includes(name) || read(test).includes("Machine");
      });
      expect(tested, `${file} declares a lifecycle; add a behaviour test beside it`).toBe(true);
    }
  });
});

describe("script contract", () => {
  const scriptFiles = () =>
    ["scripts", "eval", "specs", ...readdir("packages").map((name) => `packages/${name}/scripts`)]
      .flatMap((directory) => walk(directory, () => true))
      .filter(
        (file) =>
          /\.(ts|tsx|js|mjs|cjs|sh|bash|py|rb|zsh)$/.test(file) &&
          !/\.(test|spec)\.tsx?$/.test(file),
      );

  it("keeps repo scripts in TypeScript", () => {
    for (const file of scriptFiles()) {
      expect(file, `${file} must be a TypeScript script`).toMatch(/\.tsx?$/);
    }
  });

  it("uses Effect modules instead of Node builtins in scripts", () => {
    for (const file of scriptFiles()) {
      const source = read(file);
      if (ignoredByDirective(source, "effect-native-apis-only")) continue;
      const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, `${file} must not import a Node builtin`).not.toMatch(/from\s+["']node:/);
      expect(code, `${file} must read Config, not process.env`).not.toMatch(
        /\bprocess\.(env|argv|exit)\b/,
      );
      expect(code, `${file} must use Console, not console`).not.toMatch(/\bconsole\./);
      expect(code, `${file} must compose with Effect, not async/await`).not.toMatch(
        /(?<![\w.])(async|await)\b/,
      );
      expect(code, `${file} must expose Effect, not Promise`).not.toMatch(/\bPromise</);
    }
  });

  it("keeps published bin files as thin Effect shims", () => {
    const bins = readdir("packages").flatMap((name) =>
      walk(`packages/${name}/bin`, (file) => file.endsWith(".js")),
    );
    for (const file of bins) {
      const source = read(file);
      expect(source.split("\n").length, `${file} must stay a shim`).toBeLessThanOrEqual(10);
      expect(source, `${file} must not contain logic`).not.toMatch(
        /\b(fs|path|fs-extra|async|await)\b/,
      );
      expect(source, `${file} must import the built Effect entry point`).toMatch(
        /NodeRuntime\.runMain|import\s+["']\.\.\/dist\//,
      );
    }
  });
});

describe("repository hygiene contract", () => {
  it.effect("never tracks generated output, secrets, or local stores", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const tracked = (yield* spawner.string(
        ChildProcess.make("git", ["ls-files", "-z"], { cwd: root }),
      ))
        .split("\0")
        .filter(Boolean);
      const forbidden = tracked.filter(
        (path) =>
          /(^|\/)(dist|node_modules|\.tmp|\.agent_sources)\//.test(path) ||
          (/(^|\/)\.env(\.|$)/.test(path) && !path.endsWith(".env.example")) ||
          path.endsWith("traits.sqlite"),
      );
      expect(forbidden).toEqual([]);
      const ignore = read(".gitignore");
      for (const entry of ["dist", ".env", ".tmp"]) expect(ignore).toContain(entry);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

// A/B/C text ablations run the same code with different text; the budget test
// measures that text, so it must not turn a condition into a gate failure.
const textBudget = process.env["ARONA_EVAL"] === "1" ? describe.skip : describe;

textBudget("agent text budget contract", () => {
  it("keeps root instructions below the budget", () => {
    expect(Buffer.byteLength(read("AGENTS.md"), "utf8")).toBeLessThanOrEqual(2600);
  });

  it("keeps only relevant, reachable skills", () => {
    const skillFiles = walk(".agents/skills", (file) => file.endsWith("/SKILL.md"));
    expect(skillFiles.length).toBeLessThanOrEqual(12);
    for (const file of skillFiles) {
      const source = read(file);
      expect(source, `${file} needs frontmatter`).toMatch(/^---\nname: /);
      const description = /^description: (.+)$/m.exec(source)?.[1] ?? "";
      expect(description.length, `${file} description is too long`).toBeLessThanOrEqual(230);
      expect(source, `${file} must not reference the rat-stack reference repo`).not.toMatch(
        /rat-stack|ratstack|@rat-stack/,
      );
      expect(source, `${file} must not recommend Foldkit`).not.toMatch(/Foldkit/);
    }
  });

  it("resolves every local link in the root instructions", () => {
    for (const match of read("AGENTS.md").matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1]!;
      if (/^(https?:|#|mailto:)/.test(target)) continue;
      expect(exists(target.split("#")[0]!), `${target} must resolve from the repo root`).toBe(true);
    }
  });
});
