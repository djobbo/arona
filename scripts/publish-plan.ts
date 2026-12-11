/**
 * Pure planning helpers for the publish script: dependency order, publish
 * arguments, and reporting. Keeping them free of I/O lets the release tests
 * cover ordering and failure reporting without touching npm.
 */

export interface PublishPackage {
  readonly directory: string;
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
}

export interface PublishPlan {
  /** Packages in publish order: dependencies first, then alphabetical. */
  readonly order: ReadonlyArray<PublishPackage>;
  /** Packages left after order stabilised, i.e. inside a dependency cycle. */
  readonly cycle: ReadonlyArray<string>;
}

/** Orders packages so every workspace dependency is published first. */
export const publishPlan = (packages: ReadonlyArray<PublishPackage>): PublishPlan => {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const waiting = packages.slice().sort((left, right) => left.name.localeCompare(right.name));
  const published = new Set<string>();
  const order: Array<PublishPackage> = [];

  while (waiting.length > 0) {
    const index = waiting.findIndex((pkg) =>
      Object.keys(pkg.dependencies ?? {})
        .filter((dependency) => byName.has(dependency))
        .every((dependency) => published.has(dependency)),
    );
    if (index < 0) break;
    const next = waiting.splice(index, 1)[0];
    if (next === undefined) break;
    published.add(next.name);
    order.push(next);
  }

  return { order, cycle: waiting.map((pkg) => pkg.name) };
};

export type PublishMode = "publish" | "dry-run";

/** The vite-plus publish invocation for one package. */
export const publishArgs = (
  directory: string,
  tag: string,
  mode: PublishMode,
): ReadonlyArray<string> => [
  "pm",
  "publish",
  directory,
  "--tag",
  tag,
  "--access",
  "public",
  "--no-git-checks",
  ...(mode === "dry-run" ? ["--dry-run"] : ["--provenance"]),
];

export type PublishStatus = "published" | "skipped" | "dry-run" | "failed";

export interface PublishOutcome {
  readonly name: string;
  readonly version: string;
  readonly status: PublishStatus;
  readonly detail?: string | undefined;
}

/** A stable, greppable summary of one publish run. */
export const formatPublishReport = (outcomes: ReadonlyArray<PublishOutcome>): string => {
  const count = (status: PublishStatus) =>
    outcomes.filter((outcome) => outcome.status === status).length;
  const lines = ["Publish report:"];
  for (const outcome of outcomes) {
    const detail = outcome.detail === undefined ? "" : ` (${outcome.detail})`;
    lines.push(`  ${outcome.status.padEnd(9)} ${outcome.name}@${outcome.version}${detail}`);
  }
  lines.push(
    `  ${outcomes.length} package(s): ${count("published")} published, ${count("skipped")} skipped, ${count("dry-run")} dry-run, ${count("failed")} failed.`,
  );
  return lines.join("\n");
};

/** The failure message for a run, or undefined when nothing failed. */
export const publishFailure = (outcomes: ReadonlyArray<PublishOutcome>): string | undefined => {
  const failed = outcomes.filter((outcome) => outcome.status === "failed");
  if (failed.length === 0) return undefined;
  const details = failed
    .map(
      (outcome) => `  - ${outcome.name}@${outcome.version}: ${outcome.detail ?? "unknown error"}`,
    )
    .join("\n");
  return `Failed to publish ${failed.length} of ${outcomes.length} packages:\n${details}`;
};
