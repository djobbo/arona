import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import {
  formatPublishReport,
  publishArgs,
  publishFailure,
  publishPlan,
  type PublishPackage,
} from "./publish-plan.ts";

const pkg = (
  name: string,
  dependencies: Readonly<Record<string, string>> = {},
): PublishPackage => ({
  directory: `packages/${name.replace("@arona/", "")}`,
  name,
  version: "0.0.3",
  dependencies,
});

describe("publish order", () => {
  it("publishes dependencies before dependents", () => {
    const plan = publishPlan([
      pkg("@arona/platform-slack", { "@arona/core": "workspace:*" }),
      pkg("@arona/core"),
      pkg("@arona/tenancy", { "@arona/core": "workspace:*" }),
    ]);
    expect(plan.cycle).toEqual([]);
    expect(plan.order.map((entry) => entry.name)).toEqual([
      "@arona/core",
      "@arona/platform-slack",
      "@arona/tenancy",
    ]);
  });

  it("ignores external dependencies and stays alphabetical", () => {
    const plan = publishPlan([pkg("create-arona-app"), pkg("@arona/core")]);
    expect(plan.order.map((entry) => entry.name)).toEqual(["@arona/core", "create-arona-app"]);
  });

  it("keeps a scaffold package after the libraries it templates", () => {
    const plan = publishPlan([
      pkg("create-arona-app", { "@arona/core": "workspace:*" }),
      pkg("@arona/core"),
    ]);
    expect(plan.order.map((entry) => entry.name)).toEqual(["@arona/core", "create-arona-app"]);
  });

  it("reports packages caught in a dependency cycle", () => {
    const plan = publishPlan([
      pkg("@arona/a", { "@arona/b": "workspace:*" }),
      pkg("@arona/b", { "@arona/a": "workspace:*" }),
      pkg("@arona/c"),
    ]);
    expect(plan.order.map((entry) => entry.name)).toEqual(["@arona/c"]);
    expect(plan.cycle).toEqual(["@arona/a", "@arona/b"]);
  });

  it.prop(
    "partitions every package and publishes dependencies first",
    { edges: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])) },
    ({ edges }) => {
      const names = Array.from({ length: 6 }, (_value, index) => `@arona/p${index}`);
      const packages = names.map((name, index) =>
        pkg(
          name,
          Object.fromEntries(
            edges
              .filter(([from]) => from % names.length === index)
              .map(([, to]) => [names[to % names.length] ?? "", "workspace:*"]),
          ),
        ),
      );
      const plan = publishPlan(packages);
      const ordered = plan.order.map((entry) => entry.name);
      expect([...ordered, ...plan.cycle].sort()).toEqual([...names].sort());
      for (const entry of plan.order) {
        const position = ordered.indexOf(entry.name);
        for (const dependency of Object.keys(entry.dependencies ?? {})) {
          const dependencyPosition = ordered.indexOf(dependency);
          if (dependencyPosition >= 0) {
            expect(dependencyPosition).toBeLessThan(position);
          }
        }
      }
      return true;
    },
  );
});

describe("publish arguments", () => {
  it("publishes publicly with provenance", () => {
    const args = publishArgs("packages/core", "latest", "publish");
    expect(args).toContain("--provenance");
    expect(args).not.toContain("--dry-run");
    expect(args.join(" ")).toContain("--access public");
  });

  it("rehearses with pnpm's dry run instead of publishing", () => {
    const args = publishArgs("packages/core", "nightly", "dry-run");
    expect(args).toContain("--dry-run");
    expect(args).not.toContain("--provenance");
    expect(args).toContain("nightly");
  });
});

describe("publish reporting", () => {
  it("summarises every outcome with counts", () => {
    const report = formatPublishReport([
      { name: "@arona/core", version: "0.0.3", status: "published" },
      { name: "@arona/tenancy", version: "0.0.3", status: "skipped" },
      { name: "create-arona-app", version: "0.0.3", status: "dry-run" },
      { name: "@arona/devtools", version: "0.0.3", status: "failed", detail: "resumed" },
    ]);
    expect(report).toContain("@arona/core@0.0.3");
    expect(report).toContain("create-arona-app@0.0.3");
    expect(report).toContain("1 published, 1 skipped, 1 dry-run, 1 failed");
  });

  it("names every failed package in the failure message", () => {
    expect(
      publishFailure([{ name: "@arona/core", version: "0.0.3", status: "published" }]),
    ).toBeUndefined();
    const failure = publishFailure([
      { name: "@arona/core", version: "0.0.3", status: "failed", detail: "E404" },
      { name: "@arona/tenancy", version: "0.0.3", status: "failed", detail: "ETIMEDOUT" },
    ]);
    expect(failure).toContain("Failed to publish 2 of 2 packages");
    expect(failure).toContain("@arona/core@0.0.3: E404");
    expect(failure).toContain("@arona/tenancy@0.0.3: ETIMEDOUT");
  });

  it("explains a failure without a message", () => {
    const failure = publishFailure([{ name: "@arona/core", version: "0.0.3", status: "failed" }]);
    expect(failure).toContain("unknown error");
  });
});
