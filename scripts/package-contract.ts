import { Effect, FileSystem, Option, Path, Schema } from "effect";

/**
 * The publishing contract for every workspace package.
 *
 * The checks are pure functions over a decoded manifest plus the files that
 * exist on disk, so the repository contract test and the release scripts share
 * one definition. `packages/*` is enumerated dynamically: adding a package is
 * enough to be audited.
 */

export class ContractError extends Schema.TaggedError<
  ContractError,
  { readonly brand: unique symbol }
>()("ContractError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const ExportEntry = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]);

const BinEntry = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]);

export const PackageManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  private: Schema.optional(Schema.Boolean),
  description: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.Struct({ url: Schema.optional(Schema.String) })),
  type: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Array(Schema.String)),
  module: Schema.optional(Schema.String),
  types: Schema.optional(Schema.String),
  exports: Schema.optional(Schema.Record(Schema.String, ExportEntry)),
  bin: Schema.optional(BinEntry),
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export type PackageManifest = typeof PackageManifest.Type;

/** One violated package rule. Rule ids are stable so reports can be grepped. */
export interface Finding {
  readonly package: string;
  readonly rule: string;
  readonly message: string;
}

/** Everything the audit needs about one package. */
export interface PackageInput {
  /** Repository-relative directory, for example `packages/core`. */
  readonly directory: string;
  readonly manifest: PackageManifest;
  readonly readme: string | undefined;
  /** Output names declared in the package's `vite.config.ts` pack entries. */
  readonly buildEntries: ReadonlyArray<string>;
  /** Paths the manifest points at that exist, relative to the package root. */
  readonly existing: ReadonlySet<string>;
  /** Declared paths the package generates, for example `templates/` in .gitignore. */
  readonly generated: ReadonlySet<string>;
}

export interface WorkspacePackage {
  readonly directory: string;
  readonly manifest: PackageManifest;
  readonly readme: string | undefined;
  readonly buildEntries: ReadonlyArray<string>;
  readonly existing: ReadonlySet<string>;
  readonly generated: ReadonlySet<string>;
}

export interface Workspace {
  readonly rootVersion: string;
  readonly packages: ReadonlyArray<WorkspacePackage>;
}

const dependencyGroups = (manifest: PackageManifest) =>
  [
    ["dependencies", manifest.dependencies],
    ["peerDependencies", manifest.peerDependencies],
    ["devDependencies", manifest.devDependencies],
  ] as const;

const fileName = (directory: string): string => directory.slice(directory.lastIndexOf("/") + 1);

const stripDotSlash = (value: string): string => (value.startsWith("./") ? value.slice(2) : value);

export const entryStem = (target: string): string => {
  const base = target.slice(target.lastIndexOf("/") + 1);
  const dot = base.indexOf(".");
  return dot < 0 ? base : base.slice(0, dot);
};

const exportTargets = (entry: typeof ExportEntry.Type): ReadonlyArray<readonly [string, string]> =>
  typeof entry === "string" ? [["default", entry]] : Object.entries(entry);

const conditionTarget = (entry: typeof ExportEntry.Type, condition: string): string | undefined => {
  if (typeof entry === "string") return condition === "default" ? entry : undefined;
  return entry[condition];
};

interface BinTarget {
  readonly name: string;
  readonly target: string;
}

const binTargets = (manifest: PackageManifest): ReadonlyArray<BinTarget> => {
  if (manifest.bin === undefined) return [];
  if (typeof manifest.bin === "string") return [{ name: manifest.name, target: manifest.bin }];
  return Object.entries(manifest.bin).map(([name, target]) => ({ name, target }));
};

/** Paths a published tarball must contain, relative to the package root. */
export const declaredPaths = (manifest: PackageManifest): ReadonlyArray<string> => [
  ...(manifest.files ?? []),
  ...binTargets(manifest).map((bin) => stripDotSlash(bin.target)),
];

/** Reads the pack entry names from a `vite.config.ts` source. */
export const buildEntriesOf = (source: string): ReadonlyArray<string> => {
  const block = /entry:\s*\{([\s\S]*?)\n\s*\}/.exec(source)?.[1];
  if (block === undefined) return [];
  const entries: Array<string> = [];
  for (const match of block.matchAll(/^\s*"?(?<name>[A-Za-z0-9_-]+)"?\s*:\s*"[^"]+"/gm)) {
    const name = match.groups?.["name"];
    if (name !== undefined) entries.push(name);
  }
  return entries;
};

/** Reads the generated paths a package declares in its own `.gitignore`. */
export const generatedPathsOf = (source: string | undefined): ReadonlySet<string> => {
  const generated = new Set<string>();
  if (source === undefined) return generated;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    generated.add(line.replace(/\/$/, ""));
  }
  return generated;
};

/** Audits one package against the publishing contract. */
export const auditPackage = (input: PackageInput, rootVersion: string): ReadonlyArray<Finding> => {
  const { directory, manifest, readme, buildEntries, existing, generated } = input;
  const findings: Array<Finding> = [];
  const fail = (rule: string, message: string) => {
    findings.push({ package: manifest.name, rule, message });
  };

  const name = fileName(directory);
  const scoped = `@arona/${name}`;
  if (manifest.name !== scoped && manifest.name !== name) {
    fail("name", `${manifest.name} must be ${scoped} or ${name}`);
  }
  if (!/^(?:@arona\/)?[a-z0-9][a-z0-9-]*$/.test(manifest.name)) {
    fail("name", "must be lowercase kebab-case, scoped to @arona");
  }

  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    fail("version", `${manifest.version} is not a version`);
  }
  if (manifest.version !== rootVersion) {
    fail("version", `${manifest.version} must match the root version ${rootVersion}`);
  }

  const published = manifest.files ?? [];
  if (published.length === 0) {
    fail("files", 'must list published paths, starting with "dist"');
  } else if (!published.includes("dist")) {
    fail("files", '"dist" must be published');
  }
  for (const entry of published) {
    if (
      entry.startsWith("/") ||
      entry.split("/").includes("..") ||
      entry.split("/").includes("node_modules")
    ) {
      fail("files", `${entry} must stay inside the package`);
      continue;
    }
    // Generated output (dist, or anything the package .gitignore declares) is
    // created by the build that runs before publishing.
    if (entry !== "dist" && !existing.has(entry) && !generated.has(entry)) {
      fail("files", `${entry} is listed in files but missing from the package`);
    }
  }

  const bins = binTargets(manifest);
  for (const bin of bins) {
    const target = stripDotSlash(bin.target);
    if (target.startsWith("/") || target.split("/").includes("..")) {
      fail("bin", `${bin.target} must stay inside the package`);
      continue;
    }
    if (!existing.has(target)) fail("bin", `${bin.target} is missing`);
    const top = target.split("/")[0];
    if (top !== undefined && top !== "dist" && !published.includes(top)) {
      fail("files", `"${top}" must be in files so the bin ships`);
    }
  }

  if (manifest.exports === undefined) {
    if (bins.length === 0) {
      fail("exports", "a library package needs an exports map");
    } else if (manifest.module !== undefined) {
      if (!manifest.module.startsWith("./dist/") || !/\.m?js$/.test(manifest.module)) {
        fail("entrypoints", "module must point at a built ESM file in ./dist");
      }
    }
  } else {
    if (buildEntries.length === 0) {
      fail("exports", "no pack entry found in vite.config.ts");
    }
    const subpaths = Object.keys(manifest.exports);
    if (!subpaths.includes(".")) fail("exports", 'must declare "."');
    for (const subpath of subpaths) {
      if (!subpath.startsWith(".")) fail("exports", `${subpath} must start with "."`);
      const entry = manifest.exports[subpath];
      if (entry === undefined) continue;
      const targets = exportTargets(entry);
      if (targets.length === 0) fail("exports", `${subpath} declares no target`);
      for (const [condition, target] of targets) {
        if (!target.startsWith("./dist/")) {
          fail("exports", `${subpath} ${condition} target ${target} must live in ./dist`);
        }
        if (condition === "types" && !target.endsWith(".d.ts")) {
          fail("exports", `${subpath} types target ${target} must be a .d.ts file`);
        }
        if (condition === "import" && !target.endsWith(".js")) {
          fail("exports", `${subpath} import target ${target} must be a .js file`);
        }
        if (
          buildEntries.length > 0 &&
          (condition === "types" || condition === "import") &&
          !buildEntries.includes(entryStem(target))
        ) {
          fail(
            "exports",
            `${subpath} ${condition} target ${target} has no pack entry in vite.config.ts`,
          );
        }
      }
      const types = conditionTarget(entry, "types");
      const imported = conditionTarget(entry, "import");
      if (types === undefined) fail("exports", `${subpath} needs a "types" condition`);
      if (imported === undefined) fail("exports", `${subpath} needs an "import" condition`);
      if (
        types !== undefined &&
        imported !== undefined &&
        entryStem(types) !== entryStem(imported)
      ) {
        fail("exports", `${subpath} types and import targets must share a name`);
      }
    }

    const dot = manifest.exports["."];
    const dotTypes = dot === undefined ? undefined : conditionTarget(dot, "types");
    const dotImport = dot === undefined ? undefined : conditionTarget(dot, "import");
    if (manifest.module === undefined) {
      fail("entrypoints", "module must point at the built ESM entry");
    } else if (!manifest.module.startsWith("./dist/") || !manifest.module.endsWith(".js")) {
      fail("entrypoints", "module must point at a built ESM file in ./dist");
    } else if (dotImport !== undefined && manifest.module !== dotImport) {
      fail("entrypoints", `module ${manifest.module} must equal exports["."].import ${dotImport}`);
    }
    if (manifest.types === undefined) {
      fail("entrypoints", "types must point at the built declarations");
    } else if (!manifest.types.startsWith("./dist/") || !manifest.types.endsWith(".d.ts")) {
      fail("entrypoints", "types must point at a .d.ts file in ./dist");
    } else if (dotTypes !== undefined && manifest.types !== dotTypes) {
      fail("entrypoints", `types ${manifest.types} must equal exports["."].types ${dotTypes}`);
    }
  }

  if (readme === undefined || readme.trim() === "") {
    fail("readme", "README.md is missing");
  } else {
    const heading = readme.split("\n").find((line) => line.startsWith("# ")) ?? "";
    const title = heading.replace(/^#\s+/, "").replace(/`/g, "").trim();
    if (title !== manifest.name) {
      fail("readme", `README heading "${title}" must name ${manifest.name}`);
    }
    if (!readme.includes("```")) fail("readme", "README needs a fenced, runnable example");
    if (!readme.includes("\n## ")) fail("readme", "README needs a short section explaining why");
  }

  if (manifest.private !== true) {
    if (manifest.license === undefined || manifest.license.trim() === "") {
      fail("publish", "must declare a license");
    }
    if (manifest.description === undefined || manifest.description.trim() === "") {
      fail("publish", "must declare a description");
    }
    if (manifest.repository?.url === undefined) fail("publish", "must declare repository.url");
    if (manifest.type !== "module") fail("publish", 'must be ESM ("type": "module")');
    if (manifest.scripts?.build === undefined) {
      fail("publish", "must declare a build script so dist exists before publishing");
    }
    for (const [field, dependencies] of dependencyGroups(manifest)) {
      for (const [name, range] of Object.entries(dependencies ?? {})) {
        if (/^(?:file|link|portal):/.test(range)) {
          fail("publish", `${field}.${name} uses ${range}, which cannot be published`);
        }
      }
    }
  }

  return findings;
};

/** Audits every package, including rules that need the whole workspace. */
export const auditWorkspace = (
  packages: ReadonlyArray<PackageInput>,
  rootVersion: string,
): ReadonlyArray<Finding> => {
  const findings = packages.flatMap((input) => auditPackage(input, rootVersion));
  const names = new Map<string, number>();
  for (const input of packages) {
    names.set(input.manifest.name, (names.get(input.manifest.name) ?? 0) + 1);
  }
  for (const [name, count] of names) {
    if (count > 1)
      findings.push({ package: name, rule: "name", message: `is used by ${count} packages` });
  }
  for (const input of packages) {
    for (const [field, dependencies] of dependencyGroups(input.manifest)) {
      for (const [dependency, range] of Object.entries(dependencies ?? {})) {
        if (names.has(dependency) && !range.startsWith("workspace:")) {
          findings.push({
            package: input.manifest.name,
            rule: "publish",
            message: `${field}.${dependency} must use workspace: so the published range is rewritten`,
          });
        }
      }
    }
  }
  return findings;
};

/** Renders findings as one indented line per violation. */
export const formatFindings = (findings: ReadonlyArray<Finding>): string =>
  findings
    .map((finding) => `  - ${finding.package} [${finding.rule}] ${finding.message}`)
    .join("\n");

const decodeManifest = (text: string, file: string) =>
  Schema.decodeEffect(Schema.fromJsonString(PackageManifest))(text).pipe(
    Effect.mapError(
      (cause) => new ContractError({ message: `Invalid package manifest: ${file}`, cause }),
    ),
  );

const readText = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError((cause) => new ContractError({ message: `Could not read ${file}`, cause })),
    );
});

const readOptional = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.option, Effect.map(Option.getOrUndefined));
});

const pathExists = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .exists(file)
    .pipe(
      Effect.mapError(
        (cause) => new ContractError({ message: `Could not inspect ${file}`, cause }),
      ),
    );
});

/** Loads and decodes every `packages/*` manifest. */
export const loadWorkspace = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootManifestPath = path.join(root, "package.json");
  const rootManifest = yield* decodeManifest(yield* readText(rootManifestPath), rootManifestPath);
  const packagesDirectory = path.join(root, "packages");
  const entries = yield* fs
    .readDirectoryEntries(packagesDirectory)
    .pipe(
      Effect.mapError(
        (cause) => new ContractError({ message: `Could not read ${packagesDirectory}`, cause }),
      ),
    );

  const packages: Array<WorkspacePackage> = [];
  for (const entry of entries) {
    if (entry.type !== "Directory") continue;
    const directory = `packages/${entry.name}`;
    const manifestPath = path.join(root, directory, "package.json");
    if (!(yield* pathExists(manifestPath))) continue;
    const manifest = yield* decodeManifest(yield* readText(manifestPath), manifestPath);
    const readme = yield* readOptional(path.join(root, directory, "README.md"));
    const viteConfig = yield* readOptional(path.join(root, directory, "vite.config.ts"));
    const buildEntries = viteConfig === undefined ? [] : buildEntriesOf(viteConfig);
    const generated = generatedPathsOf(
      yield* readOptional(path.join(root, directory, ".gitignore")),
    );
    const existing = new Set<string>();
    for (const file of declaredPaths(manifest)) {
      if (yield* pathExists(path.join(root, directory, file))) existing.add(file);
    }
    packages.push({ directory, manifest, readme, buildEntries, existing, generated });
  }

  return {
    rootVersion: rootManifest.version,
    packages: packages.sort((left, right) => left.directory.localeCompare(right.directory)),
  };
});
