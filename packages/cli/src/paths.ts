import { Effect, FileSystem, Option, Path, Schema } from "effect";

/** The manifest fields the CLI reads from its own package. */
export const PackageManifestSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  engines: Schema.optional(
    Schema.Struct({
      node: Schema.optional(Schema.String),
    }),
  ),
});

export type PackageManifest = Schema.Schema.Type<typeof PackageManifestSchema>;

/** The installed package root could not be found. */
export class PackageRootError extends Schema.TaggedError<
  PackageRootError,
  { readonly message: string }
>()("PackageRootError", {
  message: Schema.String,
}) {}

const readManifest = Effect.fnUntraced(function* (manifestPath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* Schema.decodeEffect(Schema.fromJsonString(PackageManifestSchema))(
    yield* fs.readFileString(manifestPath),
  );
});

/**
 * The installed package root.
 *
 * The published CLI runs from `dist/index.js`, while tests run from
 * `src/...`; walking up to the manifest named `@arona/cli` works for both.
 */
export const findPackageRoot = Effect.fnUntraced(function* (moduleUrl: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let directory = path.dirname(yield* path.fromFileUrl(new URL(moduleUrl)));

  for (;;) {
    const manifestPath = path.join(directory, "package.json");
    if (yield* fs.exists(manifestPath)) {
      const manifest = yield* readManifest(manifestPath).pipe(Effect.option);
      if (Option.isSome(manifest) && manifest.value.name === "@arona/cli") return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return yield* new PackageRootError({
        message: `Could not find the @arona/cli package root from ${moduleUrl}`,
      });
    }
    directory = parent;
  }
});

/** The directory holding the generated templates shipped with the CLI. */
export const templatesDirectory = Effect.fnUntraced(function* (moduleUrl: string) {
  const path = yield* Path.Path;
  const root = yield* findPackageRoot(moduleUrl);
  return path.join(root, "templates");
});

/** Reads the CLI manifest from the installed package root. */
export const packageManifest = Effect.fnUntraced(function* (moduleUrl: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* findPackageRoot(moduleUrl);
  return yield* readManifest(path.join(root, "package.json"));
});
