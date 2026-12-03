#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Data, Effect } from "effect";
import { Command, Prompt } from "effect/cli";
import fs from "fs-extra";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_VERSION = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

const TEMPLATES = {
  default: "Default template with basic setup",
  simple: "Small message-component example",
  counter: "Counter component with gateway setup",
  "rick-and-morty": "Rick and Morty example with API integration",
  serverless: "HTTP interactions with a resumable message store",
  slack: "Slack bot with Block Kit messages",
  alchemy: "Cloudflare Worker deployed with Alchemy",
};

const PACKAGE_MANAGERS = {
  npm: {
    install: "npm install",
    dev: "npm run dev",
  },
  yarn: {
    install: "yarn",
    dev: "yarn dev",
  },
  pnpm: {
    install: "pnpm install",
    dev: "pnpm dev",
  },
  bun: {
    install: "bun install",
    dev: "bun dev",
  },
};

const ScaffoldError = Data.TaggedError("ScaffoldError");

const detectPackageManager = () => {
  const userAgent = process.env.npm_config_user_agent || "";
  return ["yarn", "pnpm", "bun"].find((manager) => userAgent.includes(manager)) ?? "npm";
};

const attempt = (operation, run) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new ScaffoldError({ operation, cause }),
  });

const processReadme = (content, projectName, packageManager) => {
  const pm = PACKAGE_MANAGERS[packageManager];
  return content
    .replace(/{{projectName}}/g, projectName)
    .replace(/{{installCommand}}/g, pm.install)
    .replace(/{{devCommand}}/g, pm.dev);
};

const scaffold = Effect.gen(function* () {
  yield* Effect.log("✨ Welcome to create-arona-app! ✨");

  const projectName = yield* Prompt.run(
    Prompt.String({
      message: "What is your project named?",
      default: "my-arona-app",
      validate: (input) => {
        if (!input) return Effect.fail("Project name is required");
        if (fs.existsSync(input)) return Effect.fail("Directory already exists");
        return Effect.succeed(input);
      },
    }),
  );

  const template = yield* Prompt.run(
    Prompt.Select({
      message: "Which template would you like to use?",
      choices: Object.entries(TEMPLATES).map(([value, description]) => ({
        title: value,
        value,
        description,
      })),
    }),
  );

  const detectedPackageManager = detectPackageManager();
  const packageManager = yield* Prompt.run(
    Prompt.Select({
      message: "Which package manager would you like to use?",
      choices: Object.keys(PACKAGE_MANAGERS).map((value) => ({
        title: value === detectedPackageManager ? `${value} (detected)` : value,
        value,
      })),
    }),
  );

  yield* Effect.log("Creating your Arona app...");

  const templatePath = path.join(__dirname, "..", "templates", template);
  yield* attempt("create directory", () => fs.mkdir(projectName));
  yield* attempt("copy template", () => fs.copy(templatePath, projectName));

  const packageJsonPath = path.join(projectName, "package.json");
  const packageJson = yield* attempt("read package.json", () => fs.readJson(packageJsonPath));
  packageJson.name = projectName;
  yield* attempt("write package.json", () =>
    fs.writeJson(packageJsonPath, packageJson, { spaces: 2 }),
  );

  const readmePath = path.join(projectName, "README.md");
  const readmeContent = yield* attempt("read README", () => fs.readFile(readmePath, "utf-8"));
  yield* attempt("write README", () =>
    fs.writeFile(readmePath, processReadme(readmeContent, projectName, packageManager)),
  );

  const pm = PACKAGE_MANAGERS[packageManager];
  yield* Effect.log("Project created successfully!");
  yield* Effect.log("Next steps:");
  yield* Effect.log(`  cd ${projectName}`);
  yield* Effect.log(`  ${pm.install}`);
  yield* Effect.log(`  ${pm.dev}`);
  yield* Effect.log("Happy coding! 🚀");
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logError("Failed to create project", cause).pipe(
      Effect.andThen(Effect.failCause(cause)),
    ),
  ),
);

const command = Command.make("create-arona-app", {}, () => scaffold).pipe(
  Command.withDescription("Create a new Arona app with a single command"),
);

NodeRuntime.runMain(
  Command.run(command, { version: PACKAGE_VERSION }).pipe(Effect.provide(NodeServices.layer)),
);
