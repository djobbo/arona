import { Context, DateTime, Effect, Layer, Option, Struct } from "effect";
import { Digest } from "effect/crypto";
import { checkCompatibility, type CompatibilityReport, type HostVersions } from "./compatibility";
import {
  dependencyRangeUnsatisfied,
  incompatibleHost,
  integrityMismatch,
  type IntegrityMismatch,
  invalidRange,
  missingDependency,
  packageNotFound,
  publisherMismatch,
  versionExists,
  versionNotFound,
  type PublisherMismatch,
  type CompatibilityReason,
  type DependencyRangeUnsatisfied,
  type IncompatibleHost,
  type InvalidManifest,
  type InvalidRange,
  type MissingDependency,
  type PackageNotFound,
  type StoreError,
  type VersionExists,
  type VersionNotFound,
} from "./errors";
import { checkIntegrity, type Hasher } from "./integrity";
import {
  decodeManifest,
  manifestDependencies,
  manifestKeywords,
  type BillingInterval,
  type Manifest,
  type PackageKind,
  type PackageRelease,
  type Permission,
  type Pricing,
  type Publisher,
} from "./manifest";
import { calculateRevenue, type Payout, type RevenueRequest } from "./revenue";
import { compare, maxSatisfying, parseRange, parseVersion, satisfies, type Semver } from "./semver";
import { MarketplaceStore, type MarketplaceStoreShape } from "./store";
import type { InvalidRevenueInput } from "./errors";

/** Publishes a manifest, optionally with the artifact whose digest it claims. */
export interface PublishInput {
  readonly manifest: unknown;
  readonly artifact?: Uint8Array | undefined;
}

export interface PublishOptions {
  /** Reject publishes that do not present artifact bytes. */
  readonly requireArtifact?: boolean | undefined;
}

export interface SearchQuery {
  readonly text?: string | undefined;
  readonly kind?: PackageKind | undefined;
  readonly publisher?: string | undefined;
  readonly permissions?: ReadonlyArray<Permission> | undefined;
  readonly maxPriceMinor?: number | undefined;
  /** Only rows whose manifest accepts this host. */
  readonly compatibleWith?: HostVersions | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface SearchResult {
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly items: ReadonlyArray<PackageRelease>;
}

export interface ResolveOptions {
  readonly includePrerelease?: boolean | undefined;
}

export type InstallReason = "root" | "dependency";

export interface InstallRequest {
  readonly name: string;
  readonly range?: string | undefined;
  readonly host: HostVersions;
  /** Resolve and include runtime dependencies. Defaults to true. */
  readonly includeDependencies?: boolean | undefined;
  readonly includePrerelease?: boolean | undefined;
  /** Fail the plan when a package rejects the host. Defaults to true. */
  readonly strictCompatibility?: boolean | undefined;
}

export interface InstallStep {
  readonly name: string;
  readonly version: string;
  readonly kind: PackageKind;
  readonly entry: string;
  readonly integrity: string;
  readonly permissions: ReadonlyArray<Permission>;
  readonly pricing: Pricing;
  readonly publisher: Publisher;
  readonly reason: InstallReason;
  /** The package that asked for this one, or undefined for the root. */
  readonly requestedBy: string | undefined;
  readonly requestedRange: string;
}

export interface Charge {
  readonly name: string;
  readonly version: string;
  readonly model: Pricing["model"];
  readonly currency: string;
  readonly amountMinor: number;
  readonly interval: BillingInterval | undefined;
}

export interface ChargeTotal {
  readonly currency: string;
  readonly oneTimeMinor: number;
  readonly subscriptionMonthlyMinor: number;
  readonly subscriptionYearlyMinor: number;
  readonly usageBased: boolean;
}

export interface CompatibilityEntry {
  readonly name: string;
  readonly version: string;
  readonly compatible: boolean;
  readonly reasons: ReadonlyArray<CompatibilityReason>;
}

export interface InstallPlan {
  readonly dryRun: true;
  readonly requested: { readonly name: string; readonly range: string };
  readonly root: { readonly name: string; readonly version: string };
  readonly host: HostVersions;
  readonly steps: ReadonlyArray<InstallStep>;
  readonly compatible: boolean;
  readonly compatibility: ReadonlyArray<CompatibilityEntry>;
  readonly permissions: ReadonlyArray<Permission>;
  readonly charges: ReadonlyArray<Charge>;
  readonly totals: ReadonlyArray<ChargeTotal>;
  readonly warnings: ReadonlyArray<string>;
}

export type PublishError =
  | InvalidManifest
  | VersionExists
  | PublisherMismatch
  | IntegrityMismatch
  | StoreError;
export type ResolveError = PackageNotFound | VersionNotFound | InvalidRange | StoreError;
export type PlanError =
  | PackageNotFound
  | VersionNotFound
  | InvalidRange
  | MissingDependency
  | DependencyRangeUnsatisfied
  | IncompatibleHost
  | StoreError;

const zeroVersion: Semver = { major: 0, minor: 0, patch: 0, prerelease: [], build: [] };

const versionOf = (release: PackageRelease): Semver =>
  Option.getOrElse(parseVersion(release.manifest.version), () => zeroVersion);

const newestFirst = (releases: ReadonlyArray<PackageRelease>): ReadonlyArray<PackageRelease> =>
  [...releases].sort((left, right) => compare(versionOf(right), versionOf(left)));

const clampLimit = (limit: number | undefined): number =>
  limit === undefined ? 20 : Math.min(Math.max(Math.trunc(limit), 1), 100);

const normalizeOffset = (offset: number | undefined): number =>
  offset === undefined ? 0 : Math.max(Math.trunc(offset), 0);

const textMatches = (manifest: Manifest, text: string): boolean => {
  const needle = text.trim().toLowerCase();
  if (needle === "") return true;
  const haystack = [
    manifest.name,
    manifest.description,
    manifest.publisher.id,
    manifest.publisher.name,
    ...manifestKeywords(manifest),
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(needle);
};

const matchesQuery = (release: PackageRelease, query: SearchQuery): boolean => {
  const manifest = release.manifest;
  if (query.text !== undefined && !textMatches(manifest, query.text)) return false;
  if (query.kind !== undefined && manifest.kind !== query.kind) return false;
  if (query.publisher !== undefined) {
    const publisher = query.publisher.toLowerCase();
    if (
      manifest.publisher.id.toLowerCase() !== publisher &&
      manifest.publisher.name.toLowerCase() !== publisher
    ) {
      return false;
    }
  }
  if (query.permissions !== undefined) {
    const granted = new Set<Permission>(manifest.permissions);
    if (!query.permissions.every((permission) => granted.has(permission))) return false;
  }
  if (query.maxPriceMinor !== undefined && manifest.pricing.amountMinor > query.maxPriceMinor) {
    return false;
  }
  if (
    query.compatibleWith !== undefined &&
    !checkCompatibility(manifest, query.compatibleWith).compatible
  ) {
    return false;
  }
  return true;
};

const latestMatching = (
  releases: ReadonlyArray<PackageRelease>,
  query: SearchQuery,
): ReadonlyArray<PackageRelease> => {
  const latest = new Map<string, PackageRelease>();
  for (const release of releases) {
    if (!matchesQuery(release, query)) continue;
    const current = latest.get(release.manifest.name);
    if (current === undefined || compare(versionOf(release), versionOf(current)) > 0) {
      latest.set(release.manifest.name, release);
    }
  }
  return [...latest.values()];
};

const chargeOf = (step: InstallStep): Charge => ({
  name: step.name,
  version: step.version,
  model: step.pricing.model,
  currency: step.pricing.currency,
  amountMinor: step.pricing.amountMinor,
  interval: step.pricing.interval,
});

const emptyTotal = (currency: string): ChargeTotal => ({
  currency,
  oneTimeMinor: 0,
  subscriptionMonthlyMinor: 0,
  subscriptionYearlyMinor: 0,
  usageBased: false,
});

const addCharge = (totals: Map<string, ChargeTotal>, charge: Charge): Map<string, ChargeTotal> => {
  const current = totals.get(charge.currency) ?? emptyTotal(charge.currency);
  switch (charge.model) {
    case "free":
      totals.set(charge.currency, current);
      break;
    case "one-time":
      totals.set(charge.currency, {
        ...current,
        oneTimeMinor: current.oneTimeMinor + charge.amountMinor,
      });
      break;
    case "subscription":
      totals.set(
        charge.currency,
        charge.interval === "year"
          ? {
              ...current,
              subscriptionYearlyMinor: current.subscriptionYearlyMinor + charge.amountMinor,
            }
          : {
              ...current,
              subscriptionMonthlyMinor: current.subscriptionMonthlyMinor + charge.amountMinor,
            },
      );
      break;
    case "usage":
      totals.set(charge.currency, { ...current, usageBased: true });
      break;
  }
  return totals;
};

/** The registry service: publish, read, resolve, search and plan. */
export interface MarketplaceShape {
  readonly publish: (input: PublishInput) => Effect.Effect<PackageRelease, PublishError>;
  readonly find: (
    name: string,
    version: string,
  ) => Effect.Effect<Manifest, PackageNotFound | StoreError>;
  readonly versions: (
    name: string,
  ) => Effect.Effect<ReadonlyArray<Manifest>, PackageNotFound | StoreError>;
  readonly resolve: (
    name: string,
    range: string,
    options?: ResolveOptions,
  ) => Effect.Effect<PackageRelease, ResolveError>;
  readonly search: (query: SearchQuery) => Effect.Effect<SearchResult, StoreError>;
  readonly plan: (request: InstallRequest) => Effect.Effect<InstallPlan, PlanError>;
  readonly revenue: (
    name: string,
    version: string,
    request: RevenueRequest,
  ) => Effect.Effect<Payout, PackageNotFound | StoreError | InvalidRevenueInput>;
}

export class Marketplace extends Context.Service<Marketplace, MarketplaceShape>()(
  "@arona/marketplace/Marketplace",
) {}

const operations = {
  catalog: ["publish", "find", "versions", "resolve"],
  search: ["search"],
  install: ["plan"],
  revenue: ["revenue"],
} as const satisfies Record<string, ReadonlyArray<keyof MarketplaceShape>>;

/** Publishing and version reads: the registry's catalog of releases. */
export type Catalog = Pick<MarketplaceShape, (typeof operations.catalog)[number]>;

/** Free-text and facet search over the latest release of each package. */
export type Search = Pick<MarketplaceShape, (typeof operations.search)[number]>;

/** Dry-run install planning, including dependencies, compatibility, and charges. */
export type Install = Pick<MarketplaceShape, (typeof operations.install)[number]>;

/** Revenue splits for one release. */
export type Revenue = Pick<MarketplaceShape, (typeof operations.revenue)[number]>;

/** The registry split by job, so each caller receives only what it needs. */
export interface MarketplaceProjections {
  readonly catalog: Catalog;
  readonly search: Search;
  readonly install: Install;
  readonly revenue: Revenue;
}

/** Narrows a marketplace to per-job views that delegate to the same service. */
export const projectMarketplace = (marketplace: MarketplaceShape): MarketplaceProjections => ({
  catalog: Struct.pick(marketplace, operations.catalog),
  search: Struct.pick(marketplace, operations.search),
  install: Struct.pick(marketplace, operations.install),
  revenue: Struct.pick(marketplace, operations.revenue),
});

const makeService = (
  options: PublishOptions,
): Effect.Effect<MarketplaceShape, never, MarketplaceStore | Digest.Digest> =>
  Effect.gen(function* () {
    const store: MarketplaceStoreShape = yield* MarketplaceStore;
    const digest: Hasher = yield* Digest.Digest;

    const requireRelease = (
      name: string,
      version: string,
    ): Effect.Effect<PackageRelease, PackageNotFound | StoreError> =>
      store
        .get(name, version)
        .pipe(Effect.flatMap((found) => Effect.fromOption(found, () => packageNotFound(name))));

    const publish = (input: PublishInput): Effect.Effect<PackageRelease, PublishError> =>
      Effect.gen(function* () {
        const manifest = yield* decodeManifest(input.manifest);
        const existing = yield* store.get(manifest.name, manifest.version);
        if (Option.isSome(existing)) {
          return yield* versionExists(manifest.name, manifest.version);
        }
        const published = yield* store.versions(manifest.name);
        const owner = published[0]?.manifest.publisher.id;
        if (owner !== undefined && owner !== manifest.publisher.id) {
          return yield* publisherMismatch(manifest.name, owner, manifest.publisher.id);
        }
        if (input.artifact === undefined) {
          if (options.requireArtifact === true) {
            return yield* integrityMismatch(
              manifest.name,
              manifest.version,
              manifest.integrity,
              "no artifact supplied",
            );
          }
        } else {
          const check = yield* checkIntegrity(digest, manifest, input.artifact);
          if (!check.valid) {
            return yield* integrityMismatch(
              manifest.name,
              manifest.version,
              check.expected,
              check.actual,
            );
          }
        }
        const now = yield* DateTime.now;
        const release: PackageRelease = { manifest, publishedAt: DateTime.formatIso(now) };
        const inserted = yield* store.put(release);
        if (!inserted) return yield* versionExists(manifest.name, manifest.version);
        return release;
      });

    const find = (
      name: string,
      version: string,
    ): Effect.Effect<Manifest, PackageNotFound | StoreError> =>
      requireRelease(name, version).pipe(Effect.map((release) => release.manifest));

    const versions = (
      name: string,
    ): Effect.Effect<ReadonlyArray<Manifest>, PackageNotFound | StoreError> =>
      store
        .versions(name)
        .pipe(
          Effect.flatMap((releases) =>
            releases.length === 0
              ? Effect.fail(packageNotFound(name))
              : Effect.succeed(newestFirst(releases).map((release) => release.manifest)),
          ),
        );

    const resolve = (
      name: string,
      rangeText: string,
      resolveOptions: ResolveOptions = {},
    ): Effect.Effect<PackageRelease, ResolveError> =>
      Effect.gen(function* () {
        const range = parseRange(rangeText);
        if (Option.isNone(range)) return yield* invalidRange(rangeText);
        const releases = yield* store.versions(name);
        if (releases.length === 0) return yield* packageNotFound(name);
        const best = maxSatisfying(releases.map(versionOf), range.value, resolveOptions);
        if (Option.isNone(best)) return yield* versionNotFound(name, rangeText);
        const found = releases.find((release) => compare(versionOf(release), best.value) === 0);
        if (found === undefined) return yield* versionNotFound(name, rangeText);
        return found;
      });

    const search = (query: SearchQuery): Effect.Effect<SearchResult, StoreError> =>
      store.all.pipe(
        Effect.map((releases) => {
          const items = [...latestMatching(releases, query)].sort((left, right) =>
            left.manifest.name.localeCompare(right.manifest.name),
          );
          const limit = clampLimit(query.limit);
          const offset = normalizeOffset(query.offset);
          return {
            total: items.length,
            limit,
            offset,
            items: items.slice(offset, offset + limit),
          };
        }),
      );

    const plan = (request: InstallRequest): Effect.Effect<InstallPlan, PlanError> =>
      Effect.gen(function* () {
        const rootRange = request.range ?? "*";
        const includeDependencies = request.includeDependencies !== false;
        const includePrerelease = request.includePrerelease === true;
        const strictCompatibility = request.strictCompatibility !== false;

        interface Node {
          readonly release: PackageRelease;
          readonly reason: InstallReason;
          readonly requestedBy: string | undefined;
          readonly requestedRange: string;
        }

        const resolved = new Map<string, Node>();
        const warnings: Array<string> = [];

        type VisitError = PlanError;

        const visit = (
          name: string,
          rangeText: string,
          reason: InstallReason,
          requestedBy: string | undefined,
          path: ReadonlyArray<string>,
        ): Effect.Effect<void, VisitError> =>
          Effect.gen(function* () {
            if (path.includes(name)) {
              warnings.push(`Dependency cycle: ${[...path, name].join(" -> ")}`);
              return;
            }
            const range = parseRange(rangeText);
            if (Option.isNone(range)) return yield* invalidRange(rangeText);

            const existing = resolved.get(name);
            if (existing !== undefined) {
              if (!satisfies(versionOf(existing.release), range.value, { includePrerelease })) {
                warnings.push(
                  `${name}@${existing.release.manifest.version} does not satisfy ${rangeText} requested by ${requestedBy ?? "the install root"}`,
                );
              }
              return;
            }

            const releases = yield* store.versions(name);
            if (releases.length === 0) {
              return yield* reason === "root"
                ? packageNotFound(name)
                : missingDependency(requestedBy ?? "the install root", name, rangeText);
            }

            const best = maxSatisfying(releases.map(versionOf), range.value, {
              includePrerelease,
            });
            if (Option.isNone(best)) {
              return yield* reason === "root"
                ? versionNotFound(name, rangeText)
                : dependencyRangeUnsatisfied(
                    requestedBy ?? "the install root",
                    name,
                    rangeText,
                    releases.map((release) => release.manifest.version),
                  );
            }

            const found = releases.find((release) => compare(versionOf(release), best.value) === 0);
            if (found === undefined) return yield* versionNotFound(name, rangeText);
            resolved.set(name, {
              release: found,
              reason,
              requestedBy,
              requestedRange: rangeText,
            });

            if (!includeDependencies) return;
            for (const [dependency, dependencyRange] of Object.entries(
              manifestDependencies(found.manifest),
            )) {
              yield* visit(dependency, dependencyRange, "dependency", name, [...path, name]);
            }
          });

        yield* visit(request.name, rootRange, "root", undefined, []);

        const rootNode = resolved.get(request.name);
        if (rootNode === undefined) return yield* packageNotFound(request.name);

        const ordered: Array<string> = [];
        const emitted = new Set<string>();
        const emit = (name: string): void => {
          if (emitted.has(name)) return;
          emitted.add(name);
          const node = resolved.get(name);
          if (node === undefined) return;
          for (const dependency of Object.keys(manifestDependencies(node.release.manifest))) {
            emit(dependency);
          }
          ordered.push(name);
        };
        emit(request.name);
        for (const name of resolved.keys()) emit(name);

        const compatibility: Array<CompatibilityEntry> = [];
        const steps: Array<InstallStep> = [];
        const permissions = new Set<Permission>();

        for (const name of ordered) {
          const node = resolved.get(name);
          if (node === undefined) continue;
          const release = node.release;
          const report: CompatibilityReport = checkCompatibility(release.manifest, request.host);
          compatibility.push({
            name,
            version: release.manifest.version,
            compatible: report.compatible,
            reasons: report.reasons,
          });
          for (const permission of release.manifest.permissions) permissions.add(permission);
          steps.push({
            name,
            version: release.manifest.version,
            kind: release.manifest.kind,
            entry: release.manifest.entry,
            integrity: release.manifest.integrity,
            permissions: release.manifest.permissions,
            pricing: release.manifest.pricing,
            publisher: release.manifest.publisher,
            reason: node.reason,
            requestedBy: node.requestedBy,
            requestedRange: node.requestedRange,
          });
        }

        const rejected = compatibility.find((entry) => !entry.compatible);
        if (strictCompatibility && rejected !== undefined) {
          return yield* incompatibleHost(rejected.name, rejected.version, rejected.reasons);
        }

        const charges = steps.filter((step) => step.pricing.model !== "free").map(chargeOf);
        const totals = new Map<string, ChargeTotal>();
        for (const charge of charges) addCharge(totals, charge);

        return {
          dryRun: true,
          requested: { name: request.name, range: rootRange },
          root: { name: request.name, version: rootNode.release.manifest.version },
          host: request.host,
          steps,
          compatible: rejected === undefined,
          compatibility,
          permissions: [...permissions].sort(),
          charges,
          totals: [...totals.values()].sort((left, right) =>
            left.currency.localeCompare(right.currency),
          ),
          warnings,
        };
      });

    const revenue = (
      name: string,
      version: string,
      request: RevenueRequest,
    ): Effect.Effect<Payout, PackageNotFound | StoreError | InvalidRevenueInput> =>
      find(name, version).pipe(Effect.flatMap((manifest) => calculateRevenue(manifest, request)));

    return { publish, find, versions, resolve, search, plan, revenue };
  });

/** Builds the registry service over a store, hashing artifacts with `Digest`. */
export function marketplaceLayer(
  options: PublishOptions = {},
): Layer.Layer<Marketplace, never, MarketplaceStore | Digest.Digest> {
  return Layer.effect(Marketplace, makeService(options));
}
