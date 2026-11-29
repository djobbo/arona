import path from "node:path";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { CliCommand, parseArgs, run } from "./index";

describe("parseArgs", () => {
  it("parses dev and build entries relative to the cwd", () => {
    const cwd = process.cwd();
    expect(parseArgs(["node", "arona", "dev", "./src/index.ts"])).toEqual(
      CliCommand.Dev({ entry: path.resolve(cwd, "./src/index.ts") }),
    );
    expect(parseArgs(["node", "arona", "build", "src/index.ts"])).toEqual(
      CliCommand.Build({ entry: path.resolve(cwd, "src/index.ts") }),
    );
  });

  it("shows help with no command or help", () => {
    expect(CliCommand.$is("Help")(parseArgs(["node", "arona"]))).toBe(true);
    expect(CliCommand.$is("Help")(parseArgs(["node", "arona", "help"]))).toBe(true);
  });

  it("reports a missing entry point", () => {
    const result = parseArgs(["node", "arona", "dev"]);
    expect(CliCommand.$is("Error")(result)).toBe(true);
    if (CliCommand.$is("Error")(result)) expect(result.message).toContain("entry point");
  });

  it("reports unknown commands", () => {
    const result = parseArgs(["node", "arona", "wat"]);
    expect(CliCommand.$is("Error")(result)).toBe(true);
    if (CliCommand.$is("Error")(result)) expect(result.message).toContain("Unknown command: wat");
  });
});

describe("run", () => {
  it("runs the build command with the resolved entry", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const build = vi.fn(() => Effect.void);
        const exit = vi.fn();
        yield* run(["node", "arona", "build", "src/index.ts"], { build, exit });
        expect(build).toHaveBeenCalledWith(path.resolve(process.cwd(), "src/index.ts"));
        expect(exit).not.toHaveBeenCalled();
      }),
    ));

  it("runs the dev command with the resolved entry", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const dev = vi.fn(() =>
          Effect.succeed({
            process: null,
            stop: Effect.void,
            wait: Effect.never,
          }),
        );
        yield* run(["node", "arona", "dev", "src/index.ts"], { dev });
        expect(dev).toHaveBeenCalledWith(path.resolve(process.cwd(), "src/index.ts"));
      }),
    ));

  it("logs usage for help", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const log = vi.fn();
        yield* run(["node", "arona", "help"], { log });
        expect(log).toHaveBeenCalledOnce();
        expect(String(log.mock.calls[0]?.[0])).toContain("Usage: arona");
      }),
    ));

  it("exits on errors", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = vi.fn();
        const exit = vi.fn();
        yield* run(["node", "arona", "wat"], { error, exit });
        expect(exit).toHaveBeenCalledWith(1);
        expect(error).toHaveBeenCalledOnce();
      }),
    ));
});
