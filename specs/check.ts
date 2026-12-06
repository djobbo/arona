import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, ConfigProvider, Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** Runs the bounded SessionStore TLA+ model with the downloaded TLC jar. */

class SpecError extends Schema.TaggedError<SpecError, { readonly brand: unique symbol }>()(
  "SpecError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const JAR_URL = "https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar";

const download = Effect.fnUntraced(function* (destination: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make("curl", ["-fsSL", "-o", destination, JAR_URL], {
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  if (code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new SpecError({ message: `Could not download ${JAR_URL}` });
  }
});

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const specs = import.meta.dirname;
  const jar = path.join(specs, ".tla2tools.jar");
  const javaHome = yield* Config.String("JAVA_HOME").pipe(Config.option);
  const java = Option.isSome(javaHome) ? path.join(javaHome.value, "bin", "java") : "java";

  if (!(yield* fs.exists(jar))) {
    yield* Console.log("Downloading tla2tools.jar...");
    yield* download(jar);
  }

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(
      java,
      ["-cp", jar, "tlc2.TLC", "-coverage", "1", "-config", "SessionStore.cfg", "SessionStore.tla"],
      { cwd: specs, stdin: "ignore", stdout: "inherit", stderr: "inherit" },
    ),
  );
  if (code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new SpecError({ message: `TLC exited with ${code}` });
  }
  yield* Console.log("SessionStore model checked");
});

NodeRuntime.runMain(
  program.pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
    Effect.provide(NodeServices.layer),
  ),
);
