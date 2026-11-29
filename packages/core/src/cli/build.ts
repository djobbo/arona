import { build as viteBuild } from "vite";
import { Effect } from "effect";
import { createAronaViteConfig } from "./config";
import { CliError } from "./dev";

/** Builds a bot entry for production into `<cwd>/dist/index.js`. */
export const build = (entry: string): Effect.Effect<void, CliError> =>
  Effect.gen(function* () {
    yield* Effect.logInfo("🏗️ Starting production build...");
    yield* Effect.tryPromise({
      try: () => viteBuild(createAronaViteConfig({ entry, mode: "production" })),
      catch: (cause) =>
        new CliError({
          message: "Production build failed",
          cause,
        }),
    });
    yield* Effect.logInfo("✅ Build completed successfully!");
  });
