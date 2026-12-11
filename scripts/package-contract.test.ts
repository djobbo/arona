import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Path, Schema } from "effect";
import {
  auditPackage,
  auditWorkspace,
  buildEntriesOf,
  formatFindings,
  loadWorkspace,
  PackageManifest,
  type Finding,
  type PackageInput,
} from "./package-contract.ts";

const README = (name: string) =>
  `# ${name}\n\n## Why\n\nOne reason.\n\n\`\`\`ts\nimport { thing } from "${name}";\n\`\`\`\n`;

const base = {
  name: "@arona/core",
  version: "0.0.3",
  description: "Core package",
  license: "MIT",
  repository: { type: "git", url: "https://github.com/djobbo/arona.git" },
  type: "module",
  files: ["dist"],
  module: "./dist/index.js",
  types: "./dist/index.d.ts",
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
  },
  scripts: { build: "vp pack" },
};

interface ManifestOverride {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly description?: string;
  readonly license?: string;
  readonly repository?: { readonly url?: string };
  readonly type?: string;
  readonly files?: ReadonlyArray<string>;
  readonly module?: string;
  readonly types?: string;
  readonly exports?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
  readonly bin?: string | Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

const manifest = (override: ManifestOverride = {}) =>
  Schema.decodeSync(PackageManifest)({ ...base, ...override });

const input = (override: Partial<PackageInput> = {}): PackageInput => ({
  directory: "packages/core",
  manifest: manifest(),
  readme: README("@arona/core"),
  buildEntries: ["index"],
  existing: new Set(["dist"]),
  generated: new Set(),
  ...override,
});

const audit = (
  manifestOverride: ManifestOverride = {},
  inputOverride: Partial<PackageInput> = {},
): ReadonlyArray<Finding> =>
  auditPackage(input({ manifest: manifest(manifestOverride), ...inputOverride }), "0.0.3");

const messages = (findings: ReadonlyArray<Finding>) =>
  findings.map((finding) => `${finding.rule}: ${finding.message}`).join("\n");

const rules = (findings: ReadonlyArray<Finding>) => findings.map((finding) => finding.rule).sort();

describe("package publishing contract", () => {
  it("accepts a library package that follows the contract", () => {
    expect(audit()).toEqual([]);
  });

  it("accepts a bin-only scaffold package", () => {
    const findings = audit(
      {
        name: "create-arona-app",
        description: "Create an Arona app",
        files: ["bin", "dist"],
        module: "./dist/create-arona-app.mjs",
        types: undefined,
        exports: undefined,
        bin: "bin/create-arona-app.js",
      },
      {
        directory: "packages/create-arona-app",
        readme: README("create-arona-app"),
        buildEntries: [],
        existing: new Set(["bin", "bin/create-arona-app.js", "dist"]),
      },
    );
    expect(messages(findings)).toBe("");
  });

  it("ties each package name to its directory and the @arona scope", () => {
    const findings = audit({ name: "@arona/store-sqlite" });
    expect(messages(findings)).toContain("@arona/store-sqlite");
    expect(messages(findings)).toContain("must be @arona/core or core");
  });

  it("reports a version that drifts from the root version", () => {
    expect(messages(audit({ version: "0.0.4" }))).toContain("root version 0.0.3");
    expect(rules(audit({ version: "next" }))).toContain("version");
  });

  it("requires dist and every other listed file to exist", () => {
    const findings = audit({ files: ["src"] });
    expect(messages(findings)).toContain('"dist" must be published');
    expect(messages(findings)).toContain("src is listed in files but missing");
  });

  it("rejects files entries that escape the package", () => {
    expect(messages(audit({ files: ["dist", "../core"] }))).toContain(
      "../core must stay inside the package",
    );
  });

  it("allows a generated directory declared in the package .gitignore", () => {
    const findings = audit({ files: ["dist", "templates"] }, { generated: new Set(["templates"]) });
    expect(messages(findings)).toBe("");
  });

  it("keeps exports inside dist and backed by a pack entry", () => {
    const findings = audit({
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        "./extra": { types: "./dist/extra.d.ts", import: "./dist/extra.js" },
      },
      module: "./dist/other.js",
    });
    const text = messages(findings);
    expect(text).toContain("has no pack entry");
    expect(text).toContain('module ./dist/other.js must equal exports["."].import');
  });

  it("requires a types condition for every export", () => {
    const findings = audit({
      exports: { ".": { import: "./dist/index.js" } },
    });
    expect(messages(findings)).toContain('needs a "types" condition');
    expect(messages(audit({ exports: { "./extra": "./dist/index.js" } }))).toContain(
      'must declare "."',
    );
  });

  it("rejects an export target outside dist", () => {
    const findings = audit({
      exports: { ".": { types: "./src/index.d.ts", import: "./src/index.js" } },
    });
    expect(messages(findings)).toContain("must live in ./dist");
  });

  it("requires a named README with a runnable example", () => {
    expect(messages(audit({}, { readme: undefined }))).toContain("README.md is missing");
    expect(messages(audit({}, { readme: "# Something else\n\n```ts\n```\n" }))).toContain(
      'README heading "Something else" must name @arona/core',
    );
    expect(messages(audit({}, { readme: "# @arona/core\n\n## Why\n\nNo code.\n" }))).toContain(
      "fenced, runnable example",
    );
  });

  it("requires the metadata npm needs to publish", () => {
    const findings = audit({
      license: undefined,
      description: undefined,
      repository: undefined,
    });
    const text = messages(findings);
    expect(text).toContain("must declare a license");
    expect(text).toContain("must declare a description");
    expect(text).toContain("must declare repository.url");
  });

  it("allows a private package without publish metadata", () => {
    const findings = audit({
      private: true,
      license: undefined,
      description: undefined,
      repository: undefined,
    });
    const text = messages(findings);
    expect(text).not.toContain("must not be private");
    expect(text).not.toContain("must declare a license");
    expect(text).not.toContain("must declare a description");
    expect(text).not.toContain("must declare repository.url");
  });

  it("rejects dependency protocols npm cannot resolve", () => {
    expect(messages(audit({ dependencies: { "@arona/core": "file:../core" } }))).toContain(
      "which cannot be published",
    );
  });

  it("requires a bin file to ship and exist", () => {
    const findings = audit(
      { bin: "bin/tool.js", files: ["dist"] },
      { existing: new Set(["dist"]), buildEntries: [] },
    );
    expect(messages(findings)).toContain("bin/tool.js is missing");
    expect(messages(findings)).toContain('"bin" must be in files');
  });

  it("reports duplicate package names once per extra package", () => {
    const findings = auditWorkspace(
      [input(), input({ directory: "packages/other", readme: README("@arona/core") })],
      "0.0.3",
    );
    expect(messages(findings)).toContain("is used by 2 packages");
  });

  it("requires workspace packages to use the workspace protocol", () => {
    const findings = auditWorkspace(
      [
        input(),
        input({
          directory: "packages/tenancy",
          manifest: manifest({
            name: "@arona/tenancy",
            dependencies: { "@arona/core": "^0.0.3" },
          }),
          readme: README("@arona/tenancy"),
        }),
      ],
      "0.0.3",
    );
    expect(messages(findings)).toContain("dependencies.@arona/core must use workspace:");
  });

  it("formats findings one per line", () => {
    const findings = audit({ version: "9.9.9" });
    expect(formatFindings(findings)).toMatch(/^  - @arona\/core \[version\] /);
  });
});

describe("build entry parsing", () => {
  it("reads pack entry names, including quoted names", () => {
    const entries = buildEntriesOf(`
      export default defineConfig({
        pack: {
          entry: {
            index: "src/index.ts",
            "transport-types": "src/transport/types.ts",
          },
          format: ["esm"],
        },
      });
    `);
    expect(entries).toEqual(["index", "transport-types"]);
  });

  it("returns no entries when a package has no pack block", () => {
    expect(buildEntriesOf("export default defineConfig({ test: {} });")).toEqual([]);
  });
});

describe("workspace loading", () => {
  it.effect("loads every packages/* manifest and passes the contract", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
      const workspace = yield* loadWorkspace(root);
      expect(workspace.packages.length).toBeGreaterThan(0);
      expect(workspace.packages.map((pkg) => pkg.directory)).toContain("packages/core");
      for (const pkg of workspace.packages) {
        expect(pkg.manifest.version).toBe(workspace.rootVersion);
      }
      const findings = auditWorkspace(workspace.packages, workspace.rootVersion);
      expect(formatFindings(findings)).toBe("");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
