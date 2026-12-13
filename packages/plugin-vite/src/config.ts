import path from "node:path";
import type { InlineConfig } from "vite";

export interface AronaBuildConfigOptions {
  /** Absolute path to the bot entry module. */
  readonly entry: string;
  /** Vite mode: `development` enables sourcemaps and dev output. */
  readonly mode: string;
  /** Absolute output directory. Defaults to `node_modules/.arona` or `dist`. */
  readonly outDir?: string | undefined;
  /** Absolute project root. Defaults to the process working directory. */
  readonly root?: string | undefined;
}

/**
 * Arona packages stay external in the bot bundle so native modules and peer
 * singletons resolve at runtime instead of being duplicated. Core does not
 * need to know which adapter, platform or store packages exist.
 */
const EXTERNAL = (id: string): boolean => id.startsWith("@arona/");

/**
 * Builds the SSR bundle config injected by the `arona()` Vite plugin.
 *
 * Bots are Node programs, so the entry is built as an SSR bundle. Development
 * builds go to `node_modules/.arona` so a watch run never clobbers `dist`.
 */
export const aronaBuildConfig = ({
  entry,
  mode,
  outDir,
  root = process.cwd(),
}: AronaBuildConfigOptions): InlineConfig => {
  const development = mode !== "production";
  const outputDir = outDir ?? path.resolve(root, development ? "node_modules/.arona" : "dist");

  return {
    define: {
      "process.env.NODE_ENV": JSON.stringify(mode),
    },
    build: {
      ssr: entry,
      outDir: outputDir,
      emptyOutDir: true,
      target: "node22",
      minify: false,
      sourcemap: development,
      rollupOptions: {
        external: EXTERNAL,
        output: {
          entryFileNames: "index.js",
          format: "esm",
        },
      },
    },
    ssr: {
      target: "node",
    },
  };
};
