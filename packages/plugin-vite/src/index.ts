import path from "node:path";
import dotenv from "dotenv";
import { Effect } from "effect";
import type { ConfigEnv, InlineConfig, Plugin, UserConfig } from "vite";
import {
  formatPreviewFailures,
  loadPreviews,
  previewFailures,
  RenderBudgetBuildError,
} from "./budget";
import { aronaBuildConfig } from "./config";
import { createBotSupervisor, type BotSupervisor } from "./supervisor";

export interface AronaOptions {
  /** Bot entry relative to the Vite root. */
  readonly entry: string;
  /** Absolute or root-relative output directory. */
  readonly outDir?: string | undefined;
  /** Arguments forwarded to the bot process in watch mode. */
  readonly argv?: ReadonlyArray<string> | undefined;
  /** Extra environment for the bot process in watch mode. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /**
   * A module, relative to the Vite root, that exports
   * `previews: Array<{ name, platform, payload }>` of serialized messages to
   * validate against Discord/Slack limits during a production build. Fails the
   * build when a message would be rejected by the provider.
   */
  readonly budgetPreviews?: string | undefined;
}

/** The Vite plugin Arona contributes to a bot's `vite.config.ts`. */
export interface AronaPlugin extends Omit<Plugin, "config"> {
  readonly config: (userConfig: UserConfig, env: ConfigEnv) => InlineConfig;
}

/**
 * Wraps a bot entry as a Node SSR build and, in watch mode, keeps the built
 * bot running. Use it with `vp build` and `vp build --watch --mode development`.
 *
 * Configure the entry here rather than on the command line so `vite.config.ts`
 * is the single place a bot is described.
 */
export const plugin = (options: AronaOptions): AronaPlugin => {
  let watching = false;
  let mode = "production";
  let outputFile = "";
  let root = process.cwd();
  let supervisor: BotSupervisor | undefined;

  const currentSupervisor = (): BotSupervisor => {
    if (supervisor === undefined) {
      supervisor = createBotSupervisor({
        outputFile,
        argv: options.argv,
        env: { ...options.env, NODE_ENV: mode },
      });
    }
    return supervisor;
  };

  return {
    name: "arona",
    apply: "build",
    config(userConfig, env) {
      const root = path.resolve(userConfig.root ?? process.cwd());
      dotenv.config({ path: path.resolve(root, ".env") });
      return aronaBuildConfig({
        entry: path.resolve(root, options.entry),
        mode: env.mode,
        outDir: options.outDir,
        root,
      });
    },
    configResolved(config) {
      watching = Boolean(config.build.watch);
      mode = config.mode;
      root = config.root;
      outputFile = path.resolve(config.root, config.build.outDir, "index.js");
    },
    buildStart() {
      if (watching) currentSupervisor();
      if (watching || options.budgetPreviews === undefined) return;
      return Effect.runPromise(
        loadPreviews({ root, module: options.budgetPreviews }).pipe(
          Effect.flatMap((previews) => {
            const failures = previewFailures(previews);
            return failures.length === 0
              ? Effect.void
              : Effect.fail(
                  new RenderBudgetBuildError({
                    message: formatPreviewFailures(failures),
                  }),
                );
          }),
        ),
      );
    },
    closeBundle() {
      if (watching) currentSupervisor().restart();
    },
    closeWatcher() {
      if (supervisor === undefined) return;
      Effect.runFork(supervisor.stop);
    },
  };
};

/** The `@arona/plugin-vite` namespace. */
const Arona = { plugin } as const;

export {
  formatPreviewFailures,
  loadPreviews,
  previewFailures,
  PreviewLoadError,
  readPreviews,
  RenderBudgetBuildError,
  type BudgetPreview,
  type BudgetPreviewsModule,
  type PreviewFailure,
} from "./budget";

export default Arona;
