import fs from "fs-extra";
import { join, sep } from "path";
import { fileURLToPath } from "url";
import {
  TEMPLATE_TSCONFIG,
  templatePackageJson,
  type TemplatePackageJson,
} from "./template-config";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT_DIR = join(__dirname, "..", "..", "..");
const TEMPLATES_DIR = join(__dirname, "..", "templates");
const PACKAGE_README = join(__dirname, "..", "README.md");

const IGNORED_FILES = [
  ".env",
  ".env.*",
  ".turbo",
  ".arona",
  "*.sqlite",
  "*.db",
  "node_modules",
  "dist",
  ".alchemy",
  "vite.config.ts",
  "*.test.ts",
  ".git",
  ".DS_Store",
  "*.log",
];

async function getTemplateInfo(templatePath: string) {
  const packageJson = (await fs.readJson(
    join(templatePath, "package.json"),
  )) as TemplatePackageJson;
  return {
    name: packageJson.name,
    description: packageJson.description,
  };
}

async function updatePackageReadme(templates: string[]) {
  const templateInfos = await Promise.all(
    templates.map(async (template) => {
      const info = await getTemplateInfo(join(TEMPLATES_DIR, template));
      return `- \`${template}\` - ${info.description}`;
    }),
  );

  const readmeTemplate = await fs.readFile(join(__dirname, "package-readme-template.md"), "utf-8");
  await fs.writeFile(
    PACKAGE_README,
    readmeTemplate.replace("{{templatesList}}", templateInfos.join("\n")),
  );
}

async function prepareTemplate(templatePath: string) {
  const packageJsonPath = join(templatePath, "package.json");
  const packageJson = (await fs.readJson(packageJsonPath)) as TemplatePackageJson;
  await fs.writeJson(packageJsonPath, templatePackageJson(packageJson), {
    spaces: "\t",
  });
  await fs.writeJson(join(templatePath, "tsconfig.json"), TEMPLATE_TSCONFIG, {
    spaces: "\t",
  });

  // Examples carry repo-only aliases, so the config is generated rather than
  // copied. Templates without a `vp build` script have no bot to run.
  if (packageJson.scripts?.dev?.includes("vp build") === true) {
    const devtools =
      packageJson.dependencies?.["@arona/devtools"] === undefined
        ? ""
        : 'import { DevToolsVite } from "@arona/devtools/node";\n';
    const plugins =
      packageJson.dependencies?.["@arona/devtools"] === undefined
        ? `Arona.plugin({ entry: "./src/index.ts" })`
        : `Arona.plugin({ entry: "./src/index.ts" }), DevToolsVite.plugin({ dispatch: true })`;
    await fs.writeFile(
      join(templatePath, "vite.config.ts"),
      `import Arona from "@arona/core/vite";\n${devtools}import { defineConfig } from "vite-plus";\n\nexport default defineConfig({\n  plugins: [${plugins}],\n});\n`,
    );
  }
}

async function copyTemplates() {
  try {
    await fs.remove(TEMPLATES_DIR);
    await fs.copy(join(ROOT_DIR, "examples"), TEMPLATES_DIR, {
      filter: (src) => {
        // Keep the documented example file; never copy real env files.
        if (src.endsWith(".env.example")) return true;
        // The production starter ships Docker Compose assets for this
        // repository's workspace layout, so it is not a standalone template.
        if (src.split(sep).includes("production")) return false;
        return !IGNORED_FILES.some((pattern) => {
          if (pattern.includes("*")) {
            return new RegExp(pattern.replace(".", "\\.").replace("*", ".*")).test(src);
          }
          return src.includes(pattern);
        });
      },
    });

    const templates = await fs.readdir(TEMPLATES_DIR);
    const templateContent = await fs.readFile(join(__dirname, "readme-template.md"), "utf-8");
    for (const template of templates) {
      const templatePath = join(TEMPLATES_DIR, template);
      await fs.writeFile(join(templatePath, "README.md"), templateContent);
      await prepareTemplate(templatePath);
    }

    await updatePackageReadme(templates);
    console.log("✅ Templates copied and READMEs updated successfully!");
  } catch (error) {
    console.error("❌ Failed to copy templates:", error);
    process.exit(1);
  }
}

await copyTemplates();
