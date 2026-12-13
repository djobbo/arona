import { describe, expect, it } from "vite-plus/test";
import { managerFor, type ProjectInfo } from "../../project";
import { checkProject, type DoctorInput } from "./checks";
import { formatFindings } from "../doctor";

const project = (patch: Partial<ProjectInfo> = {}): ProjectInfo => ({
  root: "/tmp/my-bot",
  manifest: {
    name: "my-bot",
    dependencies: {
      "@arona/core": "0.0.3",
      "@arona/platform-discord": "0.0.3",
    },
  },
  manifestPath: "/tmp/my-bot/package.json",
  manager: managerFor("pnpm"),
  platform: "discord",
  hasViteConfig: true,
  hasAlchemyConfig: false,
  hasWranglerConfig: false,
  envExampleKeys: ["DISCORD_APP_TOKEN", "DISCORD_APP_ID"],
  ...patch,
});

const input = (patch: Partial<DoctorInput> = {}): DoctorInput => ({
  root: "/tmp/my-bot",
  project: project(),
  env: {
    DISCORD_APP_TOKEN: "token",
    DISCORD_APP_ID: "123456789012345678",
  },
  envExampleKeys: ["DISCORD_APP_TOKEN", "DISCORD_APP_ID"],
  hasEnvFile: true,
  migrations: undefined,
  nodeVersion: "v26.14.0",
  engines: "^22.18.0 || ^24.11.0 || >=26.0.0",
  cliVersion: "0.0.3",
  ...patch,
});

describe("doctor checks", () => {
  it("passes a configured Discord project", () => {
    const findings = checkProject(input());
    expect(findings.filter((finding) => finding.severity === "fail")).toEqual([]);
    expect(findings.some((finding) => finding.id === "limits-discord")).toBe(true);
    expect(findings.some((finding) => finding.id === "limits-slack")).toBe(false);
  });

  it("names the missing env var and the exact copy command", () => {
    const findings = checkProject(
      input({
        env: {},
        hasEnvFile: false,
      }),
    );
    const token = findings.find((finding) => finding.id === "env-DISCORD_APP_TOKEN");

    expect(token?.severity).toBe("fail");
    expect(token?.fix).toContain("cp .env.example .env");
    expect(findings.some((finding) => finding.id === "env-file")).toBe(true);
  });

  it("warns when .env is missing keys from .env.example", () => {
    const findings = checkProject(
      input({
        env: { DISCORD_APP_TOKEN: "token" },
        hasEnvFile: true,
      }),
    );

    const drift = findings.find((finding) => finding.id === "env-drift");
    expect(drift?.severity).toBe("warn");
    expect(drift?.detail).toContain("DISCORD_APP_ID");
  });

  it("warns when @arona packages drift apart", () => {
    const findings = checkProject(
      input({
        project: project({
          manifest: {
            name: "my-bot",
            dependencies: {
              "@arona/core": "0.0.3",
              "@arona/platform-discord": "0.0.2",
            },
          },
        }),
      }),
    );

    const drift = findings.find((finding) => finding.id === "package-drift");
    expect(drift?.severity).toBe("warn");
  });

  it("rejects a token-shaped Discord application id", () => {
    const findings = checkProject(
      input({
        env: { DISCORD_APP_TOKEN: "token", DISCORD_APP_ID: "not-a-snowflake" },
      }),
    );

    const id = findings.find((finding) => finding.id === "env-DISCORD_APP_ID");
    expect(id?.severity).toBe("warn");
  });

  it("fails when a required D1 migration is missing", () => {
    const findings = checkProject(
      input({
        project: project({
          manifest: {
            name: "my-bot",
            dependencies: {
              "@arona/core": "0.0.3",
              "@arona/platform-discord": "0.0.3",
              "@arona/store-cloudflare": "0.0.3",
            },
          },
        }),
        migrations: ["0001_message_sessions.sql"],
      }),
    );

    const drift = findings.find((finding) => finding.id === "schema-drift");
    expect(drift?.severity).toBe("fail");
    expect(drift?.detail).toContain("0002_session_leases.sql");
  });

  it("does not fail an Alchemy app for a missing Vite config", () => {
    const findings = checkProject(
      input({
        project: project({ hasViteConfig: false, hasAlchemyConfig: true }),
      }),
    );

    expect(findings.some((finding) => finding.id === "vite-config")).toBe(false);
    expect(findings.some((finding) => finding.id === "deploy-config")).toBe(true);
    expect(findings.filter((finding) => finding.severity === "fail")).toEqual([]);
  });
});

describe("doctor report", () => {
  it("prints the fix under every problem", () => {
    const report = formatFindings([
      { id: "a", severity: "fail", title: "Missing token", fix: "Run `cp .env.example .env`" },
      { id: "b", severity: "ok", title: "Node is supported" },
    ]);

    expect(report).toContain("Missing token");
    expect(report).toContain("Fix: Run `cp .env.example .env`");
    expect(report).not.toContain("Fix: undefined");
  });
});
