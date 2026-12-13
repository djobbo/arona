import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { cliError } from "../errors";
import { inspectProject, projectRoot, type ProjectInfo } from "../project";
import { resolveBinary, runChecked } from "../process";

export type DeployTarget =
  | { readonly kind: "alchemy"; readonly binary: "alchemy" }
  | { readonly kind: "wrangler"; readonly binary: "wrangler" }
  | { readonly kind: "script"; readonly script: string };

/** Chooses the deployment entry point a project already documents. */
export const detectDeployTarget = (project: ProjectInfo): DeployTarget | undefined => {
  if (project.hasAlchemyConfig) return { kind: "alchemy", binary: "alchemy" };
  if (project.hasWranglerConfig) return { kind: "wrangler", binary: "wrangler" };
  const script = project.manifest?.scripts?.["deploy"];
  if (script !== undefined && script.trim() !== "" && !script.includes("arona deploy")) {
    return { kind: "script", script: "deploy" };
  }
  return undefined;
};

const cwd = Flag.String("cwd").pipe(Flag.withDefault("."));

const extra = Argument.String("args").pipe(Argument.variadic({ min: 0 }));

export const deployCommand = Command.make("deploy", { cwd, extra }, ({ cwd, extra }) =>
  Effect.gen(function* () {
    const root = yield* projectRoot(cwd);
    const project = yield* inspectProject(root);
    if (project.manifest === null) {
      return yield* cliError(
        `No package.json found in ${root}`,
        new Error("Missing package.json"),
        "Run `arona deploy` from the project root, or scaffold a project with `arona create <name>`.",
      );
    }

    const target = detectDeployTarget(project);
    if (target === undefined) {
      return yield* cliError(
        "No deploy target found",
        new Error("No alchemy.run.ts, wrangler config, or deploy script"),
        "Add an alchemy.run.ts (the documented production path), a wrangler.toml, or a deploy script in package.json.",
      );
    }

    if (target.kind === "script") {
      const argv = project.manager.run(target.script, extra);
      yield* Effect.log(`Deploying with ${argv.join(" ")}`);
      yield* runChecked(argv, { cwd: root }, "Project deploy script");
      return;
    }

    const binary = yield* resolveBinary(root, target.binary);
    if (binary === undefined) {
      return yield* cliError(
        `${target.binary} is not installed in this project`,
        new Error(`${target.binary} not found`),
        "Run `pnpm install` (or your package manager's install), then `arona deploy` again.",
      );
    }

    const argv = [binary, "deploy", ...extra];
    yield* Effect.log(`Deploying with ${target.binary} deploy`);
    yield* runChecked(argv, { cwd: root }, "Deploy");
    yield* Effect.log(
      "Deploy finished. Arona docs: https://djobbo.github.io/arona/guides/cloudflare/",
    );
  }),
).pipe(
  Command.withDescription("Deploy through Alchemy, Wrangler, or the project's deploy script."),
);
