import { DevToolsServer } from "@effect/ui-devtools/node";
import { layer as aronaDevtools } from "@arona/devtools";
import { DiscordHost } from "@arona/platform-discord";
import { SlackHost } from "@arona/platform-slack";
import { Cause, Deferred, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { Renderer, type Component } from "effect/ui";
import { bundleComponent, asProps, type PreviewComponent } from "./build";
import { Argument, Command, Flag } from "effect/cli";
import { cliError, type CliError } from "../../errors";
import { inspectProject, projectRoot } from "../../project";
import { renderPreviewHtml } from "./render";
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
  Flag.withDescription("Port for the DevTools server and viewer."),
);

const cwd = Flag.String("cwd").pipe(Flag.withDefault("."));

const PropsSchema = Schema.fromJsonString(Schema.Json);

type PreviewSnapshot = Deferred.Deferred<Schema.Json, CliError>;

const capture = Effect.fnUntraced(function* (snapshot: PreviewSnapshot, value: unknown) {
  const captured = yield* Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
    Effect.mapError((cause) =>
      cliError("The component produced a snapshot preview cannot encode", cause),
    ),
  );
  yield* Deferred.succeed(snapshot, captured);
});

const discordPreview = (
  component: PreviewComponent,
  props: Component.PropsInput<unknown>,
  devtoolsUrl: string,
  snapshot: PreviewSnapshot,
): Effect.Effect<never, CliError> => {
  const host = new DiscordHost({ prefix: "preview" });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* Renderer.mount(component, props, host.container);
      const current = host.snapshot();
      yield* capture(snapshot, { components: current.components });
      return yield* Effect.never;
    }),
  ).pipe(
    Effect.provide(
      Layer.merge(
        DiscordHost.layerFrom(host),
        aronaDevtools({ server: devtoolsUrl, host: "server" }),
      ),
    ),
    Effect.onError((cause) =>
      Deferred.fail(
        snapshot,
        cliError(
          `Could not mount the preview component: ${String(Cause.squash(cause))}`,
          Cause.squash(cause),
        ),
      ),
    ),
  );
};

const slackPreview = (
  component: PreviewComponent,
  props: Component.PropsInput<unknown>,
  devtoolsUrl: string,
  snapshot: PreviewSnapshot,
): Effect.Effect<never, CliError> => {
  const host = new SlackHost({ prefix: "preview" });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* Renderer.mount(component, props, host.container);
      yield* capture(snapshot, host.snapshot());
      return yield* Effect.never;
    }),
  ).pipe(
    Effect.provide(
      Layer.merge(
        SlackHost.layerFrom(host),
        aronaDevtools({ server: devtoolsUrl, host: "server" }),
      ),
    ),
    Effect.onError((cause) =>
      Deferred.fail(
        snapshot,
        cliError(
          `Could not mount the preview component: ${String(Cause.squash(cause))}`,
          Cause.squash(cause),
        ),
      ),
    ),
  );
};

export const previewCommand = Command.make(
  "preview",
  { file, platform, export: exportName, props, port, devtoolsPort, cwd },
  ({ file, platform, export: exportName, props, port, devtoolsPort, cwd }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const pathService = yield* Path.Path;
        const root = yield* projectRoot(cwd);
        const project = yield* inspectProject(root);
        if (project.manifest === null) {
          return yield* cliError(
            `No package.json found in ${root}`,
            new Error("Missing package.json"),
            "Run `arona preview` from the project root, or scaffold a project with `arona create <name>`.",
          );
        }

        const componentFile = pathService.resolve(root, file);
        const fileSystem = yield* FileSystem.FileSystem;
        if (!(yield* fileSystem.exists(componentFile).pipe(Effect.orElseSucceed(() => false)))) {
          return yield* cliError(
            `${componentFile} does not exist`,
            new Error("Missing component file"),
            "Pass the path to a component module, for example `arona preview src/counter.ts`.",
          );
        }

        const parsedProps = yield* Schema.decodeEffect(PropsSchema)(props).pipe(
          Effect.mapError((cause) =>
            cliError(
              "Could not parse --props as JSON",
              cause,
              `Pass a JSON object, for example: arona preview src/counter.ts --props '{"start":5}'.`,
            ),
          ),
        );
        const propsInput = asProps(parsedProps);
        if (propsInput === undefined) {
          return yield* cliError(
            "--props must be a JSON object",
            new Error("Invalid preview props"),
            `Pass an object, for example: arona preview src/counter.ts --props '{"start":5}'.`,
          );
        }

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

        const component = yield* bundleComponent(
          root,
          componentFile,
          Option.getOrUndefined(exportName),
        );

        const snapshot = yield* Deferred.make<Schema.Json, CliError>();
        yield* Effect.forkScoped(
          platform === "discord"
            ? discordPreview(component, propsInput, devtoolsUrl, snapshot)
            : slackPreview(component, propsInput, devtoolsUrl, snapshot),
        );
        const captured = yield* Deferred.await(snapshot);
        const componentName = pathService.basename(
          componentFile,
          pathService.extname(componentFile),
        );
        const html = renderPreviewHtml({
          platform,
          component: componentName,
          snapshot: captured,
        });

        yield* withPreviewServer(port, html, captured, (server) =>
          Effect.gen(function* () {
            yield* Effect.log(`Arona preview: ${server.url}`);
            yield* Effect.log(`Arona DevTools: ${devtoolsUrl}`);
            yield* Effect.log(`Arona DevTools MCP: ${devtoolsUrl}/mcp`);
            yield* Effect.log("Press Ctrl-C to stop the preview.");
            return yield* Effect.never;
          }),
        );
      }),
    ),
).pipe(Command.withDescription("Render one component in the browser with no platform token."));
