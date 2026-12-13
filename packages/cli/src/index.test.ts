import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, Ref } from "effect";
import { CliOutput, Command } from "effect/cli";
import { command } from "./index";

interface Captured {
  readonly events: ReadonlyArray<CliOutput.Presenter.Event>;
  readonly failed: boolean;
  readonly message: string | undefined;
}

/** Runs the real command tree, capturing the help it would print. */
const runCli = (argv: ReadonlyArray<string>): Effect.Effect<Captured> =>
  Effect.gen(function* () {
    const events = yield* Ref.make<ReadonlyArray<CliOutput.Presenter.Event>>([]);
    const presenter: CliOutput.Presenter = {
      present: (event) => Ref.update(events, (current) => [...current, event]),
    };
    const outcome = yield* Command.runWith(command, { version: "0.0.0" })(argv).pipe(
      Effect.match({
        onFailure: (error) => ({ failed: true as const, message: error.message }),
        onSuccess: () => ({ failed: false as const, message: undefined }),
      }),
      Effect.provide(Layer.merge(NodeServices.layer, CliOutput.layerPresenter(presenter))),
    );
    return { events: yield* Ref.get(events), ...outcome };
  });

const helpOf = (events: ReadonlyArray<CliOutput.Presenter.Event>) => {
  const help = events.find(
    (event): event is CliOutput.Presenter.Help => "reason" in event && "helpDoc" in event,
  );
  if (help === undefined) throw new Error("Expected a help event");
  return help.helpDoc;
};

const isInvalidInvocation = (event: CliOutput.Presenter.Event): boolean => "errors" in event;

describe("arona command tree", () => {
  it.effect("exposes create, dev, deploy, doctor and preview", () =>
    Effect.gen(function* () {
      const captured = yield* runCli(["--help"]);
      const help = helpOf(captured.events);
      const subcommands = (help.subcommands ?? []).flatMap((group) =>
        group.commands.map((subcommand) => subcommand.name),
      );
      expect(subcommands).toEqual(
        expect.arrayContaining(["create", "dev", "deploy", "doctor", "preview"]),
      );
    }),
  );

  it.effect("parses dev port, tunnel and cwd flags", () =>
    Effect.gen(function* () {
      const captured = yield* runCli(["dev", "--help"]);
      const help = helpOf(captured.events);
      const flags = help.flags.map((flag) => flag.name);
      expect(flags).toEqual(expect.arrayContaining(["port", "tunnel", "tunnel-port", "cwd"]));
      expect(help.usage).toContain("arona dev");
    }),
  );

  it.effect("parses create name, template and package manager", () =>
    Effect.gen(function* () {
      const captured = yield* runCli(["create", "--help"]);
      const help = helpOf(captured.events);
      const flags = help.flags.map((flag) => flag.name);
      expect(flags).toEqual(
        expect.arrayContaining(["template", "package-manager", "install", "cwd"]),
      );
      expect((help.args ?? []).map((argument) => argument.name)).toContain("name");
    }),
  );

  it.effect("reports an unknown subcommand as an invalid invocation", () =>
    Effect.gen(function* () {
      const captured = yield* runCli(["nope"]);
      expect(captured.failed).toBe(true);
      expect(captured.events.some(isInvalidInvocation)).toBe(true);
    }),
  );

  it.effect("parses --cwd and inspects that directory", () =>
    Effect.gen(function* () {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "arona-args-"));
      try {
        const captured = yield* runCli(["dev", "--cwd", root, "--port", "4931"]);
        expect(captured.failed).toBe(true);
        expect(captured.message).toContain(root);
        expect(captured.message).toContain("No package.json found");
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }),
  );
});
