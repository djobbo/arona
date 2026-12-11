import { Effect, Option, Schema } from "effect";
import { invalidManifest, type InvalidManifest, type ManifestIssue } from "./errors";
import { RangeText, VersionText } from "./semver";

/**
 * The marketplace manifest is the contract between publishers, registries and
 * installers. Decode untrusted JSON with {@link decodeManifest}; the schema
 * covers field shapes and the semantic checks that span fields.
 */

const packageNamePattern = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const publisherIdPattern = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const currencyPattern = /^[A-Z]{3}$/;
const integrityPattern = /^sha256-[0-9a-f]{64}$/;
const entryPattern = /^(?:\.\/)?[A-Za-z0-9@._/-]+$/;
const httpsUrlPattern = /^https:\/\/[^\s]+$/;

const nameFilter = Schema.makeFilter(
  (text: string) =>
    packageNamePattern.test(text) && text.length <= 214
      ? undefined
      : "Expected a lowercase package name, optionally scoped as @scope/name",
  { expected: "a lowercase package name" },
);

const entryFilter = Schema.makeFilter(
  (text: string) =>
    entryPattern.test(text) && !text.startsWith("/") && !text.split("/").includes("..")
      ? undefined
      : "Expected a relative entry path without traversal",
  { expected: "a relative entry path" },
);

const integrityFilter = Schema.makeFilter(
  (text: string) => (integrityPattern.test(text) ? undefined : "Expected sha256-<64 hex>"),
  { expected: "a sha256 integrity hash" },
);

const descriptionFilter = Schema.makeFilter(
  (text: string) =>
    text.trim().length > 0 && text.length <= 280
      ? undefined
      : "Expected a description of 1 to 280 characters",
  { expected: "a short description" },
);

const httpsUrlFilter = Schema.makeFilter(
  (text: string) => (httpsUrlPattern.test(text) ? undefined : "Expected an https URL"),
  { expected: "an https URL" },
);

/** The four publishable kinds. */
export const PackageKind = Schema.Literals(["component", "plugin", "template", "agency"]);
export type PackageKind = typeof PackageKind.Type;

/**
 * Host capabilities a package may request. The registry does not grant them;
 * installers use the list to show a consent prompt before mounting code.
 */
export const Permission = Schema.Literals([
  "interactions",
  "messages",
  "channels",
  "guilds",
  "storage",
  "network",
  "scheduler",
  "secrets",
  "telemetry",
  "voice",
  "files",
]);
export type Permission = typeof Permission.Type;

export const PackageName = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1), Schema.isMaxLength(214), nameFilter),
  Schema.brand("PackageName"),
);
export type PackageName = typeof PackageName.Type;

export const IntegrityHash = Schema.String.pipe(
  Schema.check(integrityFilter),
  Schema.brand("IntegrityHash"),
);
export type IntegrityHash = typeof IntegrityHash.Type;

export const EntryPath = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1), Schema.isMaxLength(512), entryFilter),
  Schema.brand("EntryPath"),
);
export type EntryPath = typeof EntryPath.Type;

const uniquePermissions = Schema.makeFilter(
  (permissions: ReadonlyArray<Permission>) => {
    const seen = new Set<string>();
    for (const permission of permissions) {
      if (seen.has(permission)) return `Duplicate permission: ${permission}`;
      seen.add(permission);
    }
    return undefined;
  },
  { expected: "a list of permissions without duplicates" },
);

export const PermissionList = Schema.Array(Permission).pipe(Schema.check(uniquePermissions));
export type PermissionList = typeof PermissionList.Type;

export const Publisher = Schema.Struct({
  id: Schema.String.pipe(
    Schema.check(
      Schema.isPattern(publisherIdPattern, {
        expected: "a lowercase publisher id",
      }),
    ),
  ),
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  url: Schema.optional(Schema.String.pipe(Schema.check(httpsUrlFilter))),
  verified: Schema.optional(Schema.Boolean),
});
export type Publisher = typeof Publisher.Type;

export const PricingModel = Schema.Literals(["free", "one-time", "subscription", "usage"]);
export type PricingModel = typeof PricingModel.Type;

export const BillingInterval = Schema.Literals(["month", "year"]);
export type BillingInterval = typeof BillingInterval.Type;

export const Pricing = Schema.Struct({
  model: PricingModel,
  /** ISO 4217 code. Amounts are integer minor units. */
  currency: Schema.String.pipe(
    Schema.check(Schema.isPattern(currencyPattern, { expected: "an ISO 4217 currency code" })),
  ),
  amountMinor: Schema.Int.pipe(
    Schema.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
  ),
  interval: Schema.optional(BillingInterval),
  /** The publisher's share of net revenue, in basis points. */
  revenueShareBps: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 10_000 }))),
});
export type Pricing = typeof Pricing.Type;

export const Compatibility = Schema.Struct({
  /** The Arona host range this release supports. */
  arona: RangeText,
  /** Optional peer package ranges the host must provide. */
  peers: Schema.optional(Schema.Record(Schema.String, RangeText)),
});
export type Compatibility = typeof Compatibility.Type;

export const Manifest = Schema.Struct({
  name: PackageName,
  kind: PackageKind,
  version: VersionText,
  description: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280), descriptionFilter),
  ),
  compatibility: Compatibility,
  entry: EntryPath,
  permissions: PermissionList,
  pricing: Pricing,
  publisher: Publisher,
  integrity: IntegrityHash,
  keywords: Schema.optional(
    Schema.Array(Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(48)))),
  ),
  /** Runtime packages this release needs, by package name and range. */
  dependencies: Schema.optional(Schema.Record(Schema.String, RangeText)),
});
export type Manifest = typeof Manifest.Type;

/** A decoded manifest plus the registry timestamp for it. */
export const PackageRelease = Schema.Struct({
  manifest: Manifest,
  publishedAt: Schema.String,
});
export type PackageRelease = typeof PackageRelease.Type;

const pricingIssues = (pricing: Pricing): ReadonlyArray<ManifestIssue> => {
  const issues: Array<ManifestIssue> = [];
  switch (pricing.model) {
    case "free":
      if (pricing.amountMinor !== 0) {
        issues.push({ path: "pricing.amountMinor", message: "A free package must cost 0" });
      }
      if (pricing.interval !== undefined) {
        issues.push({
          path: "pricing.interval",
          message: "A free package has no billing interval",
        });
      }
      break;
    case "subscription":
      if (pricing.interval === undefined) {
        issues.push({
          path: "pricing.interval",
          message: "A subscription needs a month or year interval",
        });
      }
      if (pricing.amountMinor <= 0) {
        issues.push({
          path: "pricing.amountMinor",
          message: "A subscription must cost more than 0",
        });
      }
      break;
    case "one-time":
    case "usage":
      if (pricing.interval !== undefined) {
        issues.push({
          path: "pricing.interval",
          message: `${pricing.model} pricing has no billing interval`,
        });
      }
      if (pricing.amountMinor <= 0) {
        issues.push({
          path: "pricing.amountMinor",
          message: `${pricing.model} pricing needs a price`,
        });
      }
      break;
  }
  return issues;
};

const keywordIssues = (manifest: Manifest): ReadonlyArray<ManifestIssue> => {
  const keywords = manifest.keywords ?? [];
  const seen = new Set<string>();
  const issues: Array<ManifestIssue> = [];
  for (const keyword of keywords) {
    const normalized = keyword.toLowerCase();
    if (seen.has(normalized)) {
      issues.push({ path: "keywords", message: `Duplicate keyword: ${keyword}` });
    }
    seen.add(normalized);
  }
  return issues;
};

const dependencyIssues = (manifest: Manifest): ReadonlyArray<ManifestIssue> => {
  const dependencies = manifest.dependencies ?? {};
  const issues: Array<ManifestIssue> = [];
  for (const name of Object.keys(dependencies)) {
    if (!packageNamePattern.test(name)) {
      issues.push({
        path: `dependencies.${name}`,
        message: "Dependency name is not a package name",
      });
    }
    if (name === manifest.name) {
      issues.push({ path: `dependencies.${name}`, message: "A package cannot depend on itself" });
    }
  }
  return issues;
};

const peerIssues = (manifest: Manifest): ReadonlyArray<ManifestIssue> => {
  const peers = manifest.compatibility.peers ?? {};
  const issues: Array<ManifestIssue> = [];
  for (const name of Object.keys(peers)) {
    if (!packageNamePattern.test(name)) {
      issues.push({
        path: `compatibility.peers.${name}`,
        message: "Peer name is not a package name",
      });
    }
  }
  return issues;
};

/** Cross-field checks that a struct schema cannot express. */
export const manifestIssues = (manifest: Manifest): ReadonlyArray<ManifestIssue> => [
  ...pricingIssues(manifest.pricing),
  ...keywordIssues(manifest),
  ...dependencyIssues(manifest),
  ...peerIssues(manifest),
];

/** Decodes and validates a manifest, failing with every issue found. */
export const decodeManifest = (input: unknown): Effect.Effect<Manifest, InvalidManifest> =>
  Schema.decodeUnknownEffect(Manifest)(input).pipe(
    Effect.mapError((cause) =>
      invalidManifest(cause.message, [{ path: "$", message: cause.message }]),
    ),
    Effect.flatMap((manifest) => {
      const issues = manifestIssues(manifest);
      return issues.length === 0
        ? Effect.succeed(manifest)
        : Effect.fail(invalidManifest("Manifest failed validation", issues));
    }),
  );

/** A non-failing view of validation, for CLI and HTTP responses. */
export interface ManifestInspection {
  readonly valid: boolean;
  readonly manifest: Option.Option<Manifest>;
  readonly issues: ReadonlyArray<ManifestIssue>;
}

/** Validates without failing, so a CLI can print the issues. */
export const inspectManifest = (input: unknown): Effect.Effect<ManifestInspection> =>
  decodeManifest(input).pipe(
    Effect.match({
      onFailure: (error) => ({
        valid: false,
        manifest: Option.none<Manifest>(),
        issues: error.issues,
      }),
      onSuccess: (manifest) => ({
        valid: true,
        manifest: Option.some(manifest),
        issues: [],
      }),
    }),
  );

/** Alias for {@link inspectManifest}. */
export const validateManifest = inspectManifest;

/** The keywords of a manifest, with the absent list spelled out. */
export const manifestKeywords = (manifest: Manifest): ReadonlyArray<string> =>
  manifest.keywords ?? [];

/** The declared dependencies of a manifest, with the absent map spelled out. */
export const manifestDependencies = (manifest: Manifest): Readonly<Record<string, RangeText>> =>
  manifest.dependencies ?? {};

/** The peer compatibility ranges of a manifest. */
export const manifestPeers = (manifest: Manifest): Readonly<Record<string, RangeText>> =>
  manifest.compatibility.peers ?? {};
