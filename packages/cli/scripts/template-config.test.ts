import { describe, expect, it } from "vite-plus/test";
import { LOCAL_PACKAGE_VERSION, templatePackageJson } from "./template-config";

describe("templatePackageJson", () => {
  it("resolves catalogs and workspace packages for a standalone app", () => {
    const result = templatePackageJson({
      name: "example",
      scripts: { dev: "vp build --watch --mode development", test: "vp test" },
      dependencies: {
        "@arona/core": "workspace:*",
        "@arona/platform-discord": "workspace:*",
        effect: "catalog:",
      },
      devDependencies: {
        typescript: "catalog:",
        "@types/node": "catalog:",
      },
    });

    expect(result.dependencies).toEqual({
      "@arona/core": LOCAL_PACKAGE_VERSION,
      "@arona/platform-discord": LOCAL_PACKAGE_VERSION,
      effect: "4.2.0",
    });
    expect(result.devDependencies).toEqual({
      typescript: "^5.8.3",
      "@types/node": "^26.6.10",
      "@arona/cli": LOCAL_PACKAGE_VERSION,
    });
    expect(result.scripts).toEqual({ dev: "arona dev" });
  });

  it("keeps concrete specs and can rename the project", () => {
    const result = templatePackageJson(
      {
        name: "old",
        dependencies: { effect: "4.0.0", local: "file:../local" },
      },
      "my-bot",
    );
    expect(result.name).toBe("my-bot");
    expect(result.dependencies).toEqual({ effect: "4.0.0", local: "file:../local" });
  });
});
