import { Schema } from "effect";

/**
 * The marketplace error surface.
 *
 * Every error carries the data a CLI or HTTP client needs to act on it. None of
 * them carry `unknown`: boundary decoders turn loose input into typed fields
 * before an error is constructed. Package names are `packageName` because a
 * field called `name` would shadow `Error.name`.
 */

export const ManifestIssue = Schema.Struct({
  path: Schema.String,
  message: Schema.String,
});
export type ManifestIssue = typeof ManifestIssue.Type;

export class InvalidManifest extends Schema.TaggedError<
  InvalidManifest,
  { readonly brand: unique symbol }
>()("InvalidManifest", {
  message: Schema.String,
  issues: Schema.Array(ManifestIssue),
}) {}

export class InvalidRange extends Schema.TaggedError<
  InvalidRange,
  { readonly brand: unique symbol }
>()("InvalidRange", {
  range: Schema.String,
  message: Schema.String,
}) {}

export class InvalidRequest extends Schema.TaggedError<
  InvalidRequest,
  { readonly brand: unique symbol }
>()("InvalidRequest", {
  message: Schema.String,
}) {}

export class PackageNotFound extends Schema.TaggedError<
  PackageNotFound,
  { readonly brand: unique symbol }
>()("PackageNotFound", {
  packageName: Schema.String,
  message: Schema.String,
}) {}

export class VersionNotFound extends Schema.TaggedError<
  VersionNotFound,
  { readonly brand: unique symbol }
>()("VersionNotFound", {
  packageName: Schema.String,
  range: Schema.String,
  message: Schema.String,
}) {}

export class VersionExists extends Schema.TaggedError<
  VersionExists,
  { readonly brand: unique symbol }
>()("VersionExists", {
  packageName: Schema.String,
  version: Schema.String,
  message: Schema.String,
}) {}

/** A package name is already owned by a different publisher id. */
export class PublisherMismatch extends Schema.TaggedError<
  PublisherMismatch,
  { readonly brand: unique symbol }
>()("PublisherMismatch", {
  packageName: Schema.String,
  expectedPublisher: Schema.String,
  actualPublisher: Schema.String,
  message: Schema.String,
}) {}

export class IntegrityMismatch extends Schema.TaggedError<
  IntegrityMismatch,
  { readonly brand: unique symbol }
>()("IntegrityMismatch", {
  packageName: Schema.String,
  version: Schema.String,
  expected: Schema.String,
  actual: Schema.String,
  message: Schema.String,
}) {}

export class MissingDependency extends Schema.TaggedError<
  MissingDependency,
  { readonly brand: unique symbol }
>()("MissingDependency", {
  packageName: Schema.String,
  dependency: Schema.String,
  range: Schema.String,
  message: Schema.String,
}) {}

export class DependencyRangeUnsatisfied extends Schema.TaggedError<
  DependencyRangeUnsatisfied,
  { readonly brand: unique symbol }
>()("DependencyRangeUnsatisfied", {
  packageName: Schema.String,
  dependency: Schema.String,
  range: Schema.String,
  available: Schema.Array(Schema.String),
  message: Schema.String,
}) {}

/** One reason a package cannot be installed on a host. */
export const CompatibilityReason = Schema.Struct({
  /** `arona` or a peer package name. */
  scope: Schema.String,
  /** The range the package declares. */
  constraint: Schema.String,
  /** The version the host provides, or the empty string when it is missing. */
  actual: Schema.String,
  message: Schema.String,
});
export type CompatibilityReason = typeof CompatibilityReason.Type;

export class IncompatibleHost extends Schema.TaggedError<
  IncompatibleHost,
  { readonly brand: unique symbol }
>()("IncompatibleHost", {
  packageName: Schema.String,
  version: Schema.String,
  reasons: Schema.Array(CompatibilityReason),
  message: Schema.String,
}) {}

export class StoreError extends Schema.TaggedError<StoreError, { readonly brand: unique symbol }>()(
  "StoreError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class InvalidRevenueInput extends Schema.TaggedError<
  InvalidRevenueInput,
  { readonly brand: unique symbol }
>()("InvalidRevenueInput", {
  message: Schema.String,
}) {}

export const invalidManifest = (
  message: string,
  issues: ReadonlyArray<ManifestIssue>,
): InvalidManifest => new InvalidManifest({ message, issues });

export const invalidRange = (range: string): InvalidRange =>
  new InvalidRange({ range, message: `Invalid semantic version range: ${range}` });

export const packageNotFound = (name: string): PackageNotFound =>
  new PackageNotFound({ packageName: name, message: `Package not found: ${name}` });

export const versionNotFound = (name: string, range: string): VersionNotFound =>
  new VersionNotFound({
    packageName: name,
    range,
    message: `No version of ${name} satisfies ${range}`,
  });

export const versionExists = (name: string, version: string): VersionExists =>
  new VersionExists({
    packageName: name,
    version,
    message: `${name}@${version} is already published; versions are immutable`,
  });

export const publisherMismatch = (
  packageName: string,
  expectedPublisher: string,
  actualPublisher: string,
): PublisherMismatch =>
  new PublisherMismatch({
    packageName,
    expectedPublisher,
    actualPublisher,
    message: `${packageName} is owned by publisher ${expectedPublisher}, not ${actualPublisher}`,
  });

export const integrityMismatch = (
  name: string,
  version: string,
  expected: string,
  actual: string,
): IntegrityMismatch =>
  new IntegrityMismatch({
    packageName: name,
    version,
    expected,
    actual,
    message: `Artifact digest ${actual} does not match the manifest digest ${expected}`,
  });

export const missingDependency = (
  name: string,
  dependency: string,
  range: string,
): MissingDependency =>
  new MissingDependency({
    packageName: name,
    dependency,
    range,
    message: `${name} depends on ${dependency}@${range}, which is not published`,
  });

export const dependencyRangeUnsatisfied = (
  name: string,
  dependency: string,
  range: string,
  available: ReadonlyArray<string>,
): DependencyRangeUnsatisfied =>
  new DependencyRangeUnsatisfied({
    packageName: name,
    dependency,
    range,
    available,
    message: `${name} depends on ${dependency}@${range}; published versions: ${available.join(", ") || "none"}`,
  });

export const incompatibleHost = (
  name: string,
  version: string,
  reasons: ReadonlyArray<CompatibilityReason>,
): IncompatibleHost =>
  new IncompatibleHost({
    packageName: name,
    version,
    reasons,
    message: `${name}@${version} is not compatible with this host`,
  });

export const storeError = (message: string, cause?: unknown): StoreError =>
  new StoreError(cause === undefined ? { message } : { message, cause });

export const invalidRevenueInput = (message: string): InvalidRevenueInput =>
  new InvalidRevenueInput({ message });
