import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { inspectProject } from "../../project";
import { checkProject } from "./checks";
import { formatFindings } from "../doctor";

const roots: string[] = [];

const fixture = (
  files: Readonly<Record<string, string>>,
): { root: string; input: ReturnType<typeof baseInput> } => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arona-doctor-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return { root, input: baseInput(root) };
};

const baseInput = (root: string) => ({
  root,
  project: inspectProject(root),
  env: {},
  envExampleKeys: [] as ReadonlyArray<string>,
  nodeVersion: "v26.14.0",
  engines: "^22.18.0 || ^24.11.0 || >=26.0.0",
  cliVersion: "0.0.3",
});

const discordProject = {
  "package.json": JSON.stringify({
    name: "my-bot",
    dependencies: {
      "@arona/core": "0.0.3",
      "@arona/platform-discord": "0.0.3",
    },
  }),
  "vite.config.ts": "export default {}",
  ".env.example": "DISCORD_APP_TOKEN=\nDISCORD_APP_ID=\n",
};

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("doctor checks", () => {
  it("passes a configured Discord project", () => {
    const { root } = fixture({
      ...discordProject,
      ".env": "DISCORD_APP_TOKEN=token\nDISCORD_APP_ID=123456789012345678\n",
    });
    const input = {
      ...baseInput(root),
      env: {
        DISCORD_APP_TOKEN: "token",
        DISCORD_APP_ID: "123456789012345678",
      },
      envExampleKeys: ["DISCORD_APP_TOKEN", "DISCORD_APP_ID"],
    };

    const findings = checkProject(input);
    expect(findings.filter((finding) => finding.severity === "fail")).toEqual([]);
    expect(findings.some((finding) => finding.id === "limits-discord")).toBe(true);
  });

  it("names the missing env var and the exact copy command", () => {
    const { root } = fixture(discordProject);
    const findings = checkProject(baseInput(root));
    const token = findings.find((finding) => finding.id === "env-DISCORD_APP_TOKEN");

    expect(token?.severity).toBe("fail");
    expect(token?.fix).toContain("cp .env.example .env");
    expect(findings.some((finding) => finding.id === "env-file")).toBe(true);
  });

  it("warns when .env is missing keys from .env.example", () => {
    const { root } = fixture({
      ...discordProject,
      ".env": "DISCORD_APP_TOKEN=token\n",
    });
    const input = {
      ...baseInput(root),
      env: { DISCORD_APP_TOKEN: "token" },
      envExampleKeys: ["DISCORD_APP_TOKEN", "DISCORD_APP_ID"],
    };

    const drift = checkProject(input).find((finding) => finding.id === "env-drift");
    expect(drift?.severity).toBe("warn");
    expect(drift?.detail).toContain("DISCORD_APP_ID");
  });

  it("warns when @arona packages drift apart", () => {
    const { root } = fixture({
      ...discordProject,
      "package.json": JSON.stringify({
        name: "my-bot",
        dependencies: {
          "@arona/core": "0.0.3",
          "@arona/platform-discord": "0.0.2",
        },
      }),
      ".env": "DISCORD_APP_TOKEN=token\nDISCORD_APP_ID=123456789012345678\n",
    });
    const input = {
      ...baseInput(root),
      env: { DISCORD_APP_TOKEN: "token", DISCORD_APP_ID: "123456789012345678" },
    };

    const drift = checkProject(input).find((finding) => finding.id === "package-drift");
    expect(drift?.severity).toBe("warn");
  });

  it("rejects a token-shaped Discord application id", () => {
    const { root } = fixture({
      ...discordProject,
      ".env": "DISCORD_APP_TOKEN=token\nDISCORD_APP_ID=not-a-snowflake\n",
    });
    const input = {
      ...baseInput(root),
      env: { DISCORD_APP_TOKEN: "token", DISCORD_APP_ID: "not-a-snowflake" },
    };

    const id = checkProject(input).find((finding) => finding.id === "env-DISCORD_APP_ID");
    expect(id?.severity).toBe("warn");
  });

  it("warns when the Cloudflare store ships without its migrations", () => {
    const { root } = fixture({
      ...discordProject,
      "package.json": JSON.stringify({
        name: "my-bot",
        dependencies: {
          "@arona/core": "0.0.3",
          "@arona/platform-discord": "0.0.3",
          "@arona/store-cloudflare": "0.0.3",
        },
      }),
      ".env": "DISCORD_APP_TOKEN=token\nDISCORD_APP_ID=123456789012345678\n",
    });
    const input = {
      ...baseInput(root),
      env: { DISCORD_APP_TOKEN: "token", DISCORD_APP_ID: "123456789012345678" },
    };

    const drift = checkProject(input).find((finding) => finding.id === "schema-drift");
    expect(drift?.severity).toBe("warn");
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
