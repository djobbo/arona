import { Effect } from "effect";
import fs from "fs";
import path from "path";
import {
  aronaDependencyVersions,
  parseEnvFile,
  readIfPresent,
  satisfiesEngines,
  type Platform,
  type ProjectInfo,
} from "../../project";

export type Severity = "ok" | "info" | "warn" | "fail";

export interface Finding {
  readonly id: string;
  readonly severity: Severity;
  readonly title: string;
  readonly detail?: string;
  readonly fix?: string;
}

export interface DoctorInput {
  readonly root: string;
  readonly project: ProjectInfo;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly envExampleKeys: ReadonlyArray<string>;
  readonly nodeVersion: string;
  readonly engines: string;
  readonly cliVersion: string;
}

const REQUIRED_ENV: Readonly<Record<Exclude<Platform, "none">, ReadonlyArray<string>>> = {
  discord: ["DISCORD_APP_TOKEN", "DISCORD_APP_ID"],
  slack: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"],
  both: ["DISCORD_APP_TOKEN", "DISCORD_APP_ID", "SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"],
};

const isSnowflake = (value: string): boolean => /^\d{17,20}$/.test(value);

/** Local checks that need no network and no platform token. */
export const checkProject = (input: DoctorInput): ReadonlyArray<Finding> => {
  const findings: Finding[] = [];
  const add = (
    severity: Severity,
    id: string,
    title: string,
    detail?: string,
    fix?: string,
  ): void => {
    findings.push({
      id,
      severity,
      title,
      ...(detail === undefined ? {} : { detail }),
      ...(fix === undefined ? {} : { fix }),
    });
  };

  if (input.project.manifest === null) {
    add(
      "fail",
      "project-manifest",
      `No readable package.json in ${input.root}`,
      "Run arona commands from the project root.",
      "Run `arona create <name>` to scaffold a project, then `cd <name>`.",
    );
    return findings;
  }

  add("ok", "project-manifest", `Project ${input.project.manifest.name ?? "(unnamed)"} found`);

  if (!input.project.hasViteConfig) {
    add(
      "fail",
      "vite-config",
      "vite.config.ts is missing",
      "arona dev builds the bot through the Arona Vite plugin.",
      "Restore the template's vite.config.ts, or scaffold a new app with `arona create <name>`.",
    );
  } else {
    add("ok", "vite-config", "vite.config.ts found");
  }

  if (!satisfiesEngines(input.nodeVersion, input.engines)) {
    add(
      "fail",
      "node-version",
      `Node ${input.nodeVersion} is outside the supported range (${input.engines})`,
      "Every Arona package declares the same engine range.",
      "Install Node 22.18+, 24.11+, or 26+: `nvm install 24 && nvm use 24`.",
    );
  } else {
    add("ok", "node-version", `Node ${input.nodeVersion} is supported`);
  }

  if (input.project.platform === "none") {
    add(
      "fail",
      "platform",
      "No Arona platform package is installed",
      "A bot needs @arona/platform-discord or @arona/platform-slack.",
      "Install one with `pnpm add @arona/platform-discord` or `pnpm add @arona/platform-slack` (use your package manager).",
    );
  } else {
    add("ok", "platform", `Platform: ${input.project.platform}`);
  }

  if (input.project.platform !== "none") {
    const required = REQUIRED_ENV[input.project.platform] ?? [];
    const envFile = readIfPresent(path.join(input.root, ".env"));
    if (envFile === undefined) {
      add(
        "fail",
        "env-file",
        ".env is missing",
        `The ${input.project.platform} client reads its secrets from .env.`,
        input.project.envExampleKeys.length > 0
          ? "Run `cp .env.example .env`, then fill in the values."
          : "Run `touch .env`, then add the variables below.",
      );
    } else {
      add("ok", "env-file", ".env found");
    }

    for (const key of required) {
      const value = input.env[key];
      if (value === undefined || value.trim() === "") {
        add(
          "fail",
          `env-${key}`,
          `${key} is missing`,
          "The bot cannot authenticate without it.",
          envFile === undefined
            ? input.project.envExampleKeys.includes(key)
              ? `Run \`cp .env.example .env\`, then set ${key}.`
              : `Run \`touch .env\`, then add ${key}.`
            : `Set ${key} in .env (portal instructions are in the Discord and Slack guides), then run \`arona doctor\` again.`,
        );
        continue;
      }
      if (key === "DISCORD_APP_ID" && !isSnowflake(value)) {
        add(
          "warn",
          `env-${key}`,
          `${key} does not look like a Discord snowflake`,
          `Got ${value.length} characters; Discord application ids are 17-20 digits.`,
          "Copy the Application ID from the Discord Developer Portal's General Information page into .env.",
        );
        continue;
      }
      if (key === "SLACK_BOT_TOKEN" && !value.startsWith("xoxb-")) {
        add(
          "warn",
          `env-${key}`,
          "SLACK_BOT_TOKEN is not a bot token",
          "Bot tokens start with xoxb-.",
          "Copy the Bot User OAuth Token from Slack's OAuth & Permissions page into .env.",
        );
        continue;
      }
      if (key === "SLACK_APP_TOKEN" && !value.startsWith("xapp-")) {
        add(
          "warn",
          `env-${key}`,
          "SLACK_APP_TOKEN is not an app-level token",
          "App-level tokens start with xapp-.",
          "Create an app-level token with the connections:write scope on Slack's Basic Information page, then update .env.",
        );
        continue;
      }
      add("ok", `env-${key}`, `${key} is set`);
    }

    const optional: Readonly<Record<string, string>> =
      input.project.platform === "slack"
        ? {
            SLACK_PORT: "The port for Slack Socket Mode. It defaults to 3000.",
          }
        : input.project.platform === "discord"
          ? {
              DISCORD_DEV_GUILD_ID:
                "Commands register in this guild immediately; leave empty to register globally (up to an hour).",
            }
          : {};

    for (const [key, detail] of Object.entries(optional)) {
      if (input.env[key] === undefined) {
        add("info", `env-${key}`, `${key} is not set`, detail);
      }
    }

    const missingFromEnv = input.envExampleKeys.filter((key) => input.env[key] === undefined);
    if (envFile !== undefined && missingFromEnv.length > 0) {
      add(
        "warn",
        "env-drift",
        `.env is missing ${missingFromEnv.length} key${missingFromEnv.length === 1 ? "" : "s"} from .env.example`,
        missingFromEnv.join(", "),
        "Run `diff .env.example .env` and add the missing keys (env files are not migrated automatically).",
      );
    }
  }

  const versions = aronaDependencyVersions(input.project.manifest);
  const concrete = [
    ...new Set(
      Object.entries(versions)
        .filter(([, spec]) => !/^workspace:|^catalog:|^file:|^link:/.test(spec))
        .map(([, spec]) => spec),
    ),
  ];
  if (concrete.length > 1) {
    add(
      "warn",
      "package-drift",
      "@arona/* packages are on different versions",
      Object.entries(versions)
        .map(([name, spec]) => `${name}: ${spec}`)
        .join(", "),
      "Set every @arona/* dependency to one version in package.json, then run `pnpm install` (or your package manager's install).",
    );
  } else if (concrete.length === 1) {
    add("ok", "package-drift", `All @arona/* packages use ${concrete[0]}`);
  }

  const storeVersion = versions["@arona/store-cloudflare"];
  if (storeVersion !== undefined) {
    const migrations = path.join(
      input.root,
      "node_modules",
      "@arona",
      "store-cloudflare",
      "migrations",
      "0001_message_sessions.sql",
    );
    if (!fs.existsSync(migrations)) {
      add(
        "warn",
        "schema-drift",
        "@arona/store-cloudflare migrations are not installed",
        `Expected ${migrations}. D1 deploys then run without the session schema.`,
        "Run `pnpm install` (or your package manager's install) so the published migrations directory is present, then redeploy with `arona deploy`.",
      );
    } else {
      add("ok", "schema-drift", "D1 session migrations are present");
    }
  }

  if (input.project.platform === "discord" || input.project.platform === "both") {
    add(
      "info",
      "limits-discord",
      "Discord limits",
      "4,000 characters per message, 40 components per message, 5 components per action row, 100-character interaction ids.",
      "Keep generated copy short and split large views into separate messages; arona doctor reports violations before Discord rejects them.",
    );
  }
  if (input.project.platform === "slack" || input.project.platform === "both") {
    add(
      "info",
      "limits-slack",
      "Slack limits",
      "50 blocks per message, 3,000 characters per section, 2,000 characters per button label.",
      "Split long Block Kit views into sections or messages; Slack truncates or rejects oversized payloads.",
    );
  }

  return findings;
};

/** Loads `.env` without replacing values already present in the process. */
export const loadEnv = (root: string): Record<string, string | undefined> => {
  const file = readIfPresent(path.join(root, ".env"));
  return {
    ...(file === undefined ? {} : parseEnvFile(file)),
    ...process.env,
  };
};

const networkFinding = async (
  id: string,
  label: string,
  run: () => Promise<Finding>,
): Promise<Finding> => {
  try {
    return await run();
  } catch (cause) {
    return {
      id,
      severity: "warn",
      title: `Could not verify ${label} online`,
      detail: cause instanceof Error ? cause.message : String(cause),
      fix: `Check your network, then run \`arona doctor --online\` again.`,
    };
  }
};

const discordOnline = async (
  env: Readonly<Record<string, string | undefined>>,
): Promise<ReadonlyArray<Finding>> => {
  const token = env["DISCORD_APP_TOKEN"];
  if (token === undefined || token.trim() === "") return [];
  const headers = { Authorization: `Bot ${token}` };
  return [
    await networkFinding("online-discord-token", "the Discord token", async () => {
      const response = await fetch("https://discord.com/api/v10/users/@me", { headers });
      if (response.status === 401) {
        return {
          id: "online-discord-token",
          severity: "fail",
          title: "Discord rejected DISCORD_APP_TOKEN",
          detail: "The token is invalid or was reset.",
          fix: "Reset the token in the Discord Developer Portal's Bot page and put the new value in .env.",
        };
      }
      if (!response.ok) {
        return {
          id: "online-discord-token",
          severity: "warn",
          title: `Discord returned HTTP ${response.status} for the token check`,
          fix: "Retry shortly; Discord may be rate limiting or unavailable.",
        };
      }
      const body = (await response.json()) as { username?: string };
      return {
        id: "online-discord-token",
        severity: "ok",
        title: `Discord token works${body.username === undefined ? "" : ` (${body.username})`}`,
      };
    }),
    await networkFinding("online-discord-app", "the Discord application", async () => {
      const response = await fetch("https://discord.com/api/v10/applications/@me", { headers });
      if (!response.ok) {
        return {
          id: "online-discord-app",
          severity: "warn",
          title: `Discord returned HTTP ${response.status} for the application check`,
          fix: "Confirm the bot owns this application and the token has access to it.",
        };
      }
      const body = (await response.json()) as {
        install_params?: { scopes?: ReadonlyArray<string> };
      };
      const scopes = body.install_params?.scopes ?? [];
      if (!scopes.includes("applications.commands")) {
        return {
          id: "online-discord-app",
          severity: "fail",
          title: "The Discord install link is missing the applications.commands scope",
          detail:
            scopes.length === 0
              ? "No install parameters are configured."
              : `Scopes: ${scopes.join(", ")}`,
          fix: "Open Installation in the Discord Developer Portal, add bot and applications.commands, then reinstall the app.",
        };
      }
      return {
        id: "online-discord-app",
        severity: "ok",
        title: "Discord install scopes include applications.commands",
      };
    }),
  ];
};

const slackOnline = async (
  env: Readonly<Record<string, string | undefined>>,
): Promise<ReadonlyArray<Finding>> => {
  const botToken = env["SLACK_BOT_TOKEN"];
  const appToken = env["SLACK_APP_TOKEN"];
  const findings: Finding[] = [];

  if (botToken !== undefined && botToken.trim() !== "") {
    findings.push(
      await networkFinding("online-slack-bot", "the Slack bot token", async () => {
        const response = await fetch("https://slack.com/api/auth.test", {
          method: "POST",
          headers: { Authorization: `Bearer ${botToken}` },
        });
        const scopes = response.headers.get("x-oauth-scopes") ?? "";
        if (!response.ok) {
          return {
            id: "online-slack-bot",
            severity: "warn",
            title: `Slack returned HTTP ${response.status} for auth.test`,
            fix: "Retry shortly; Slack may be rate limiting or unavailable.",
          };
        }
        const body = (await response.json()) as { ok?: boolean; error?: string; team?: string };
        if (body.ok !== true) {
          return {
            id: "online-slack-bot",
            severity: "fail",
            title: `Slack rejected SLACK_BOT_TOKEN (${body.error ?? "unknown error"})`,
            fix: "Copy the Bot User OAuth Token from Slack's OAuth & Permissions page into .env.",
          };
        }
        const missing = ["chat:write", "commands"].filter(
          (scope) =>
            scopes !== "" &&
            !scopes
              .split(",")
              .map((entry) => entry.trim())
              .includes(scope),
        );
        if (missing.length > 0) {
          return {
            id: "online-slack-bot",
            severity: "fail",
            title: `The Slack bot token is missing ${missing.join(", ")}`,
            detail: `Granted scopes: ${scopes}`,
            fix: "Add the missing scopes on Slack's OAuth & Permissions page, then reinstall the app.",
          };
        }
        return {
          id: "online-slack-bot",
          severity: "ok",
          title: `Slack bot token works${body.team === undefined ? "" : ` (${body.team})`}`,
        };
      }),
    );
  }

  if (appToken !== undefined && appToken.trim() !== "") {
    findings.push(
      await networkFinding("online-slack-app", "the Slack app token", async () => {
        const response = await fetch("https://slack.com/api/apps.connections.open", {
          method: "POST",
          headers: { Authorization: `Bearer ${appToken}` },
        });
        const body = (await response.json()) as { ok?: boolean; error?: string };
        if (body.ok !== true) {
          return {
            id: "online-slack-app",
            severity: "fail",
            title: `Slack rejected SLACK_APP_TOKEN (${body.error ?? "unknown error"})`,
            fix: "Create an app-level token with connections:write on Slack's Basic Information page and update .env.",
          };
        }
        return { id: "online-slack-app", severity: "ok", title: "Slack app token works" };
      }),
    );
  }

  return findings;
};

/** Network checks that use the project's tokens, never persisting them. */
export const checkOnline = (input: DoctorInput): Effect.Effect<ReadonlyArray<Finding>> => {
  const hasDiscordToken = (input.env["DISCORD_APP_TOKEN"] ?? "").trim() !== "";
  const hasSlackToken = (input.env["SLACK_BOT_TOKEN"] ?? "").trim() !== "";
  if (input.project.platform === "none" || (!hasDiscordToken && !hasSlackToken)) {
    return Effect.succeed([]);
  }
  return Effect.promise(async () => {
    const findings: Finding[] = [];
    if (input.project.platform === "discord" || input.project.platform === "both") {
      findings.push(...(await discordOnline(input.env)));
    }
    if (input.project.platform === "slack" || input.project.platform === "both") {
      findings.push(...(await slackOnline(input.env)));
    }
    return findings;
  });
};
