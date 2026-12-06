import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { packageManifest } from "../paths";
import { inspectProject, projectRoot } from "../project";
import {
  checkOnline,
  checkProject,
  loadEnv,
  type DoctorInput,
  type Finding,
  type Severity,
} from "./doctor/checks";

const packageInfo = packageManifest(import.meta.url);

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

export const doctorCommand = Command.make(
  "doctor",
  { online, json, cwd },
  ({ online, json, cwd }) =>
    Effect.gen(function* () {
      const root = projectRoot(cwd);
      const project = inspectProject(root);
      const env = loadEnv(root);
      const input: DoctorInput = {
        root,
        project,
        env,
        envExampleKeys: project.envExampleKeys,
        nodeVersion: process.version,
        engines: packageInfo.engines?.node ?? ">=22.18.0",
        cliVersion: packageInfo.version ?? "0.0.0",
      };

      const local = checkProject(input);
      const remote = online ? yield* checkOnline(input) : [];
      const findings = [...local, ...remote];

      if (json) {
        yield* Effect.log(JSON.stringify({ root, findings }, null, 2));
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
        if (failures > 0) process.exitCode = 1;
      }

      if (json && findings.some((finding) => finding.severity === "fail")) process.exitCode = 1;
    }),
).pipe(Command.withDescription("Check env vars, permissions, platform limits and schema drift."));
