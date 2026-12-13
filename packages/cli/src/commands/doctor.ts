import { Console, Effect, FileSystem, Option, Path } from "effect";
import { Command, Flag } from "effect/cli";
import { cliError } from "../errors";
import { packageManifest } from "../paths";
import { inspectProject, parseEnvFile, projectRoot } from "../project";
import {
  checkOnline,
  checkProject,
  type DoctorInput,
  type Finding,
  type Severity,
} from "./doctor/checks";

const symbols: Readonly<Record<Severity, string>> = {
  ok: "✓",
  info: "•",
  warn: "!",
  fail: "✗",
};

const color = (severity: Severity, text: string): string => {
  const code = severity === "fail" ? 31 : severity === "warn" ? 33 : severity === "ok" ? 32 : 36;
  return `\u001b[${code}m${text}\u001b[0m`;
};

/** Renders findings as the text report a terminal user reads. */
export const formatFindings = (findings: ReadonlyArray<Finding>): string => {
  const lines: string[] = [];
  for (const finding of findings) {
    lines.push(`${color(finding.severity, symbols[finding.severity])} ${finding.title}`);
    if (finding.detail !== undefined && finding.severity !== "ok") {
      lines.push(`  ${finding.detail}`);
    }
    if (finding.fix !== undefined) lines.push(`  Fix: ${finding.fix}`);
  }
  return lines.join("\n");
};

const online = Flag.Boolean("online").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Also validate tokens, install scopes and Slack scopes against the platform APIs.",
  ),
);

const json = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print the findings as JSON."),
);

const cwd = Flag.String("cwd").pipe(Flag.withDefault("."));

const loadEnv = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const envPath = path.join(root, ".env");
  const hasEnvFile = yield* fs.exists(envPath);
  const file = hasEnvFile ? parseEnvFile(yield* fs.readFileString(envPath)) : {};
  return {
    hasEnvFile,
    env: { ...file, ...process.env },
  };
});

const installedMigrations = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, "node_modules", "@arona", "store-cloudflare", "migrations");
  if (!(yield* fs.exists(directory))) return undefined;
  return yield* fs.readDirectory(directory).pipe(Effect.option, Effect.map(Option.getOrUndefined));
});

export const doctorCommand = Command.make(
  "doctor",
  { online, json, cwd },
  ({ online, json, cwd }) =>
    Effect.gen(function* () {
      const root = yield* projectRoot(cwd);
      const project = yield* inspectProject(root);
      const { env, hasEnvFile } = yield* loadEnv(root);
      const migrations = yield* installedMigrations(root);
      const manifest = yield* packageManifest(import.meta.url).pipe(
        Effect.mapError((cause) => cliError("Could not read the @arona/cli manifest", cause)),
      );
      const input: DoctorInput = {
        root,
        project,
        env,
        envExampleKeys: project.envExampleKeys,
        hasEnvFile,
        migrations,
        nodeVersion: process.version,
        engines: manifest.engines?.node ?? ">=22.18.0",
        cliVersion: manifest.version ?? "0.0.0",
      };

      const local = checkProject(input);
      const remote = online ? yield* checkOnline(input) : [];
      const findings = [...local, ...remote];

      if (json) {
        // Machine output goes straight to stdout; the default logger prefixes
        // a timestamp and level, which makes `JSON.parse` fail.
        yield* Console.log(JSON.stringify({ root, findings }, null, 2));
      } else {
        yield* Effect.log(`Arona doctor — ${root}`);
        yield* Effect.log(formatFindings(findings));
        const failures = findings.filter((finding) => finding.severity === "fail").length;
        const warnings = findings.filter((finding) => finding.severity === "warn").length;
        yield* Effect.log(
          failures === 0
            ? `No blocking problems${warnings > 0 ? ` (${warnings} warning${warnings === 1 ? "" : "s"})` : ""}.`
            : `${failures} problem${failures === 1 ? "" : "s"} need attention${warnings > 0 ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}.`,
        );
      }

      const failures = findings.filter((finding) => finding.severity === "fail").length;
      if (failures > 0) {
        return yield* cliError(
          `arona doctor found ${failures} problem${failures === 1 ? "" : "s"}`,
          new Error("Doctor findings"),
          "Fix the findings above, then run `arona doctor` again.",
        );
      }
    }),
).pipe(Command.withDescription("Check env vars, permissions, platform limits and schema drift."));
