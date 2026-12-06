const CATALOG_VERSIONS: Readonly<Record<string, string>> = {
  effect: "4.2.0",
  typescript: "^5.8.3",
  "@types/node": "^26.6.10",
  "vite-plus": "1.8.0",
};

// The nightly workflow sets this to the version it publishes, so scaffolded
// apps install the same packages. Local template builds keep the `dev` tag.
export const LOCAL_PACKAGE_VERSION = process.env["ARONA_TEMPLATE_PACKAGE_VERSION"] ?? "dev";

export const TEMPLATE_TSCONFIG = {
  compilerOptions: {
    lib: ["ESNext"],
    target: "ESNext",
    module: "ESNext",
    moduleDetection: "force",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    verbatimModuleSyntax: true,
    noEmit: true,
    strict: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: true,
    noFallthroughCasesInSwitch: true,
    noUncheckedIndexedAccess: true,
  },
  include: ["src/**/*"],
} as const;

type DependencyMap = Record<string, string>;

export interface TemplatePackageJson {
  name?: string | undefined;
  description?: string | undefined;
  version?: string | undefined;
  private?: boolean | undefined;
  type?: string | undefined;
  module?: string | undefined;
  scripts?: Record<string, string> | undefined;
  dependencies?: DependencyMap | undefined;
  devDependencies?: DependencyMap | undefined;
  peerDependencies?: DependencyMap | undefined;
  [key: string]: unknown;
}

/** Resolves workspace-only specs so a scaffolded app can be installed alone. */
export const templatePackageJson = (
  packageJson: TemplatePackageJson,
  projectName?: string,
): TemplatePackageJson => {
  const rewrite = (dependencies: DependencyMap | undefined) => {
    if (!dependencies) return undefined;
    const out: DependencyMap = {};
    for (const [name, spec] of Object.entries(dependencies)) {
      if (spec === "workspace:*" || spec.startsWith("workspace:")) {
        out[name] = LOCAL_PACKAGE_VERSION;
      } else if (spec === "catalog:") {
        out[name] = CATALOG_VERSIONS[name] ?? spec;
      } else {
        out[name] = spec;
      }
    }
    return out;
  };

  const scripts = { ...packageJson.scripts };
  delete scripts.test;

  // The bundled CLI owns the development command, so a scaffolded app does
  // not need to remember `vp build --watch` or `alchemy dev`. The CLI package
  // is injected beside the bot dependencies.
  const runsBot = scripts.dev !== undefined;
  if (runsBot) scripts.dev = "arona dev";

  let devDependencies = rewrite(packageJson.devDependencies);
  if (runsBot) {
    devDependencies ??= {};
    devDependencies["@arona/cli"] = LOCAL_PACKAGE_VERSION;
  }

  const result: TemplatePackageJson = {
    ...packageJson,
    scripts,
    dependencies: rewrite(packageJson.dependencies),
    devDependencies,
  };
  if (projectName) result.name = projectName;
  if (packageJson.peerDependencies) {
    result.peerDependencies = rewrite(packageJson.peerDependencies);
  }
  return result;
};
