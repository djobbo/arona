import { DevToolsServer } from "@effect/ui-devtools/node";
import { Effect, Layer } from "effect";
import { Command, Flag } from "effect/cli";
import { CliError, cliError } from "../errors";
import { inspectProject, projectRoot } from "../project";
import { resolveBinary, runForeground } from "../process";
import { startTunnel } from "../tunnel";

const port = Flag.Int("port").pipe(
  Flag.withDefault(DevToolsServer.defaultPort),
  Flag.withDescription("Port for the DevTools server and viewer."),
);

const tunnel = Flag.Boolean("tunnel").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Expose a local callback port through a cloudflared quick tunnel."),
);

const tunnelPort = Flag.Int("tunnel-port").pipe(
  Flag.withDefault(8787),
  Flag.withDescription("Local port the tunnel forwards to. Defaults to 8787."),
);

const cwd = Flag.String("cwd").pipe(Flag.withDefault("."));

const devtoolsLayer = (serverPort: number) =>
  Layer.build(DevToolsServer.layer({ port: serverPort, dispatch: true })).pipe(
    Effect.mapError((cause) =>
      cliError(
        `The DevTools server could not listen on port ${serverPort}`,
        cause,
        `Stop the process using port ${serverPort}, or run \`arona dev --port <free-port>\`.`,
      ),
    ),
  );

/** Picks the project's own development command. */
export const devArgv = (
  root: string,
  hasAlchemyConfig: boolean,
): Effect.Effect<ReadonlyArray<string>, CliError> => {
  if (hasAlchemyConfig) {
    const alchemy = resolveBinary(root, "alchemy");
    if (alchemy !== undefined) return Effect.succeed([alchemy, "dev"]);
  }
  const vp = resolveBinary(root, "vp");
  if (vp !== undefined) return Effect.succeed([vp, "build", "--watch", "--mode", "development"]);
  return Effect.fail(
    cliError(
      "Could not find the project's development runner",
      new Error("vite-plus is not installed"),
      "Run `pnpm install` (or your package manager's install) in the project, then run `arona dev` again.",
    ),
  );
};

export const devCommand = Command.make(
  "dev",
  { port, tunnel, tunnelPort, cwd },
  ({ port, tunnel, tunnelPort, cwd }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = projectRoot(cwd);
        const project = inspectProject(root);
        if (project.manifest === null) {
          return yield* cliError(
            `No package.json found in ${root}`,
            new Error("Missing package.json"),
            "Run `arona create <name>` to scaffold a project, or run `arona dev` from the project root.",
          );
        }

        const argv = yield* devArgv(root, project.hasAlchemyConfig);
        const url = DevToolsServer.url({ port });

        yield* devtoolsLayer(port);
        yield* Effect.log(`Arona DevTools: ${url}`);
        yield* Effect.log(`Arona DevTools MCP: ${url}/mcp`);
        yield* Effect.log(
          `Arona viewer: ${url} (set ARONA_DEVTOOLS_URL for the bot; arona dev does it for you)`,
        );

        const environment: Record<string, string> = {
          NODE_ENV: "development",
          ARONA_DEVTOOLS_URL: url,
          ARONA_DEVTOOLS_MCP_URL: `${url}/mcp`,
        };

        if (tunnel) {
          const started = yield* Effect.acquireRelease(startTunnel(root, tunnelPort), (current) =>
            Effect.sync(() => current.stop()),
          );
          environment["ARONA_PUBLIC_URL"] = started.url;
          environment["PUBLIC_URL"] = started.url;
          yield* Effect.log(`Public callback URL: ${started.url}`);
        }

        yield* Effect.log(`Starting ${argv.join(" ")} — press Ctrl-C to stop.`);
        const code = yield* runForeground(argv, { cwd: root, env: environment });
        if (code !== 0) {
          return yield* cliError(
            `The development process exited with code ${code}`,
            new Error(`exit ${code}`),
            "Fix the error above, then run `arona dev` again.",
          );
        }
      }),
    ),
).pipe(
  Command.withDescription(
    "Start the bot in watch mode, the DevTools server, the viewer, and optional tunnels.",
  ),
);
