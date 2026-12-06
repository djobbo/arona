import { Effect, FileSystem, Path, Schema } from "effect";
import { build as viteBuild } from "vite";
import type { Component } from "effect/ui";
import { cliError, type CliError } from "../../errors";

/** A component with its erased service requirement pinned to `never`. */
export type PreviewComponent = Component.Members<
  string,
  unknown,
  unknown,
  unknown,
  unknown,
  never,
  never,
  unknown
>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads one property from a component function or object after checking its type. */
const field = (value: unknown, key: string): unknown => {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    return undefined;
  return (value as Record<string, unknown>)[key];
};

/** Runtime-validated adapter: a component root exposes `init` and `view`. */
const isComponent = (value: unknown): value is PreviewComponent =>
  typeof field(value, "init") === "function" && typeof field(value, "view") === "function";

const asComponent = (value: unknown): PreviewComponent | undefined =>
  isComponent(value) ? value : undefined;

/** Runtime-validated adapter for effect/ui's erased props input. */
export const asProps = (value: Schema.Json): Component.PropsInput<unknown> => {
  if (!isRecord(value)) {
    throw new Error("Preview props must be a JSON object");
  }
  return value as Component.PropsInput<unknown>;
};

const moduleNamespace = (value: unknown): Readonly<Record<string, unknown>> => {
  if (!isRecord(value)) throw new Error("The preview bundle did not produce a module namespace");
  return value;
};

/** Builds the project's component file into one ESM module the CLI can import. */
export const bundleComponent = Effect.fnUntraced(function* (
  root: string,
  componentFile: string,
  exportName?: string,
): Effect.fn.Return<PreviewComponent, CliError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cache = path.join(root, "node_modules", ".arona", "preview");
  const outDir = path.join(cache, "dist");

  yield* fs
    .makeDirectory(cache, { recursive: true })
    .pipe(Effect.mapError((cause) => cliError("Could not create the preview cache", cause)));

  yield* Effect.tryPromise({
    try: () =>
      viteBuild({
        configFile: false,
        root,
        logLevel: "silent",
        build: {
          ssr: componentFile,
          outDir,
          emptyOutDir: true,
          target: "node22",
          minify: false,
          sourcemap: false,
          rollupOptions: {
            output: { entryFileNames: "component.mjs", format: "esm" },
            external: [/^@arona\//, /^effect($|\/)/, /^@effect\//, /^node:/],
          },
        },
      }),
    catch: (cause) =>
      cliError(
        "Could not build the preview component",
        cause,
        "Check that the component file compiles and its imports resolve, then run `arona preview` again.",
      ),
  });

  const built = path.join(outDir, "component.mjs");
  if (!(yield* fs.exists(built).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* cliError(
      "The preview build did not produce a module",
      new Error(`Missing ${built}`),
      "Run `arona preview` again; if it keeps failing, run `arona doctor`.",
    );
  }

  const builtUrl = yield* path
    .toFileUrl(built)
    .pipe(Effect.mapError((cause) => cliError("Could not address the preview bundle", cause)));
  const loaded = yield* Effect.tryPromise({
    try: () => import(builtUrl.toString()),
    catch: (cause) =>
      cliError(
        "Could not load the preview component",
        cause,
        "The component probably imports a module preview cannot resolve; check the file's imports.",
      ),
  });

  const namespace = moduleNamespace(loaded);
  const component =
    exportName === undefined
      ? (asComponent(namespace["default"]) ??
        asComponent(namespace["component"]) ??
        Object.values(namespace)
          .map(asComponent)
          .find((value) => value !== undefined))
      : asComponent(namespace[exportName]);

  if (component === undefined) {
    return yield* cliError(
      exportName === undefined
        ? "The preview module does not export an Arona component"
        : `The preview module does not export a component named ${exportName}`,
      new Error("No component export"),
      exportName === undefined
        ? "Export it as default, as `component`, or pass --export <name>."
        : "Check the export name, or omit --export to use the module's first component.",
    );
  }
  return component;
});
