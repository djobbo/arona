import { DevToolsServer } from "@effect/ui-devtools/node";
import fs from "fs-extra";
import path from "path";
import { pathToFileURL } from "url";
import { Effect, Layer, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { cliError } from "../../errors";
import { inspectProject, projectRoot } from "../../project";
import { buildPreviewRunner, previewEntry } from "./build";
import { renderPreviewHtml, type PreviewPlatform } from "./render";
import { withPreviewServer } from "./server";

const file = Argument.String("file").pipe(
  Argument.withDescription("Component module to preview, for example src/counter.ts."),
);

const platform = Flag.Literals("platform", ["discord", "slack"]).pipe(
  Flag.withDefault("discord"),
  Flag.withDescription("Platform vocabulary the component view uses."),
);

const exportName = Flag.String("export").pipe(
  Flag.optional,
  Flag.withDescription("Named export to render when the module has more than one component."),
);

const props = Flag.String("props").pipe(
  Flag.withDefault("{}"),
  Flag.withDescription("JSON props passed to the component's init."),
);

const port = Flag.Int("port").pipe(
  Flag.withDefault(4315),
  Flag.withDescription("Port for the inert browser preview."),
);

const devtoolsPort = Flag.Int("devtools-port").pipe(
  Flag.withDefault(DevToolsServer.defaultPort),
  Flag.withDescription("Port for the optional DevTools server and viewer."),
);

const cwd = Flag.String("cwd").pipe(Flag.withDefault("."));

const parseProps = (raw: string): Effect.Effect<unknown, import("../../errors").CliError> => {
  try {
    return Effect.succeed(JSON.parse(raw) as unknown);
  } catch (cause) {
    return Effect.fail(
      cliError(
        "Could not parse --props as JSON",
        cause,
        `Pass a JSON object, for example: arona preview src/counter.ts --props '{"start":5}'.`,
      ),
    );
  }
};

export const previewCommand = Command.make(
  "preview",
  { file, platform, export: exportName, props, port, devtoolsPort, cwd },
  ({ file, platform, export: exportName, props, port, devtoolsPort, cwd }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = projectRoot(cwd);
        const project = inspectProject(root);
        if (project.manifest === null) {
          return yield* cliError(
            `No package.json found in ${root}`,
            new Error("Missing package.json"),
            "Run `arona preview` from the project root, or scaffold a project with `arona create <name>`.",
          );
        }

        const componentFile = path.resolve(root, file);
        if (!fs.existsSync(componentFile)) {
          return yield* cliError(
            `${componentFile} does not exist`,
            new Error("Missing component file"),
            "Pass the path to a component module, for example `arona preview src/counter.ts`.",
          );
        }

        const parsedProps = yield* parseProps(props);
        const exportNameValue = Option.getOrUndefined(exportName);
        const hasDevtools =
          project.manifest.dependencies?.["@arona/devtools"] !== undefined ||
          project.manifest.devDependencies?.["@arona/devtools"] !== undefined;

        const devtoolsUrl = DevToolsServer.url({ port: devtoolsPort });
        yield* Layer.build(DevToolsServer.layer({ port: devtoolsPort })).pipe(
          Effect.mapError((cause) =>
            cliError(
              `The DevTools server could not listen on port ${devtoolsPort}`,
              cause,
              `Stop the process using port ${devtoolsPort}, or pass --devtools-port <free-port>.`,
            ),
          ),
        );

        const runner = yield* Effect.acquireRelease(
          buildPreviewRunner(
            root,
            previewEntry({
              componentUrl: pathToFileURL(componentFile).href,
              platform: platform as PreviewPlatform,
              props: parsedProps,
              ...(exportNameValue === undefined ? {} : { exportName: exportNameValue }),
              ...(hasDevtools ? { devtoolsUrl } : {}),
            }),
          ),
          (running) => Effect.promise(() => running.stop()),
        );

        const componentName = path.basename(componentFile, path.extname(componentFile));
        const html = renderPreviewHtml({
          platform: runner.platform,
          component: componentName,
          snapshot: runner.snapshot,
        });

        yield* withPreviewServer(port, html, runner.snapshot, (server) =>
          Effect.gen(function* () {
            yield* Effect.log(`Arona preview: ${server.url}`);
            yield* Effect.log(`Arona DevTools: ${devtoolsUrl}`);
            yield* Effect.log(`Arona DevTools MCP: ${devtoolsUrl}/mcp`);
            if (!hasDevtools) {
              yield* Effect.log(
                "DevTools streaming is off because the project does not depend on @arona/devtools; the preview page is fully self-contained.",
              );
            }
            yield* Effect.log("Press Ctrl-C to stop the preview.");
            return yield* Effect.never;
          }),
        );
      }),
    ),
).pipe(Command.withDescription("Render one component in the browser with no platform token."));
