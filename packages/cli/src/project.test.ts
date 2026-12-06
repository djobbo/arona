import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  aronaDependencyVersions,
  detectPackageManager,
  detectPlatform,
  parseEnvFile,
  parseNodeVersion,
  satisfiesEngines,
} from "./project";

describe("parseEnvFile", () => {
  it("reads quoted values, export prefixes and comments", () => {
    const values = parseEnvFile(
      [
        "# comment",
        "DISCORD_APP_TOKEN=abc.def",
        'DISCORD_APP_ID="123456789012345678"',
        "export SLACK_BOT_TOKEN='xoxb-test'",
        "SLACK_PORT=3000 # local only",
        "EMPTY=",
      ].join("\n"),
    );

    expect(values).toEqual({
      DISCORD_APP_TOKEN: "abc.def",
      DISCORD_APP_ID: "123456789012345678",
      SLACK_BOT_TOKEN: "xoxb-test",
      SLACK_PORT: "3000",
      EMPTY: "",
    });
  });

  it("ignores malformed lines instead of throwing", () => {
    expect(parseEnvFile("not a pair\n=value\nKEY=value")).toEqual({ KEY: "value" });
  });
});

describe("satisfiesEngines", () => {
  const range = "^22.18.0 || ^24.11.0 || >=26.0.0";

  it("accepts the supported lines", () => {
    expect(satisfiesEngines("v22.18.0", range)).toBe(true);
    expect(satisfiesEngines("v24.11.3", range)).toBe(true);
    expect(satisfiesEngines("v26.0.0", range)).toBe(true);
    expect(satisfiesEngines("v27.1.0", range)).toBe(true);
  });

  it("rejects older patch and major releases", () => {
    expect(satisfiesEngines("v22.17.9", range)).toBe(false);
    expect(satisfiesEngines("v23.9.0", range)).toBe(false);
    expect(satisfiesEngines("v25.0.0", range)).toBe(false);
  });

  it("parses bare versions", () => {
    expect(parseNodeVersion("24.11.0")).toEqual({ major: 24, minor: 11, patch: 0 });
  });
});

describe("detectPlatform", () => {
  it("reports discord, slack, both and none", () => {
    expect(detectPlatform({ dependencies: { "@arona/platform-discord": "0.0.3" } })).toBe(
      "discord",
    );
    expect(detectPlatform({ devDependencies: { "@arona/platform-slack": "0.0.3" } })).toBe("slack");
    expect(
      detectPlatform({
        dependencies: {
          "@arona/platform-discord": "0.0.3",
          "@arona/platform-slack": "0.0.3",
        },
      }),
    ).toBe("both");
    expect(detectPlatform({ dependencies: { effect: "4.2.0" } })).toBe("none");
  });
});

describe("detectPackageManager", () => {
  it("honours packageManager before lockfiles", async () => {
    const manager = await Effect.runPromise(
      detectPackageManager("/tmp", { packageManager: "yarn@4.0.0" }).pipe(
        Effect.provide(NodeServices.layer),
      ),
    );
    expect(manager.name).toBe("yarn");
  });
});

describe("aronaDependencyVersions", () => {
  it("collects both dependency sections", () => {
    expect(
      aronaDependencyVersions({
        dependencies: { "@arona/core": "0.0.3", effect: "4.2.0" },
        devDependencies: { "@arona/devtools": "0.0.2" },
      }),
    ).toEqual({ "@arona/core": "0.0.3", "@arona/devtools": "0.0.2" });
  });
});
