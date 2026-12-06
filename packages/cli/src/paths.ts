import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

/**
 * The installed package root.
 *
 * The published CLI runs from `dist/index.js`, while tests run from
 * `src/...`; walking up to the manifest named `arona` works for both.
 */
export const findPackageRoot = (moduleUrl: string): string => {
  let directory = path.dirname(fileURLToPath(moduleUrl));
  for (;;) {
    const manifest = path.join(directory, "package.json");
    if (fs.existsSync(manifest)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as { name?: string };
        if (parsed.name === "@arona/cli") return directory;
      } catch {
        // Keep walking: a malformed parent manifest is not this package.
      }
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error(`Could not find the arona package root from ${moduleUrl}`);
    }
    directory = parent;
  }
};

/** The directory holding the generated templates shipped with the CLI. */
export const templatesDirectory = (moduleUrl: string): string =>
  path.join(findPackageRoot(moduleUrl), "templates");

export interface PackageManifest {
  readonly version?: string | undefined;
  readonly engines?: { readonly node?: string | undefined } | undefined;
}

/** Reads the CLI manifest from the installed package root. */
export const packageManifest = (moduleUrl: string): PackageManifest => {
  const manifest = path.join(findPackageRoot(moduleUrl), "package.json");
  return JSON.parse(fs.readFileSync(manifest, "utf8")) as PackageManifest;
};
