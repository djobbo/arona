import { Option, Order, Schema } from "effect";

/**
 * Semantic versions and ranges, implemented with Effect `Schema` and `Order`.
 *
 * Arona's marketplace cannot depend on a Node semver package: the registry core
 * runs unchanged on Node, Cloudflare Workers and browsers. This module covers
 * the parts of semver 2.0.0 and node-semver range syntax that manifests and
 * install requests use: exact versions, partial versions, `^`, `~`, comparator
 * sets, wildcards, hyphen ranges and `||` unions.
 */

/** A parsed semantic version. `build` never participates in precedence. */
export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: ReadonlyArray<string>;
  readonly build: ReadonlyArray<string>;
}

const numericIdentifier = /^(?:0|[1-9]\d*)$/;

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const prereleasePattern =
  /^(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*$/;
const buildPattern = /^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/;

const group = (match: RegExpExecArray, index: number): Option.Option<string> =>
  Option.fromNullishOr(match[index]);

const safeInteger = (text: string): Option.Option<number> => {
  if (!numericIdentifier.test(text)) return Option.none();
  const value = Number(text);
  return Number.isSafeInteger(value) ? Option.some(value) : Option.none();
};

const parsePrerelease = (text: string): Option.Option<ReadonlyArray<string>> =>
  prereleasePattern.test(text) ? Option.some(text.split(".")) : Option.none();

const parseBuild = (text: string): Option.Option<ReadonlyArray<string>> =>
  buildPattern.test(text) ? Option.some(text.split(".")) : Option.none();

/** Parses an exact semantic version, rejecting leading zeroes and bad identifiers. */
export const parseVersion = (text: string): Option.Option<Semver> => {
  const match = versionPattern.exec(text);
  if (match === null) return Option.none();

  const major = group(match, 1);
  const minor = group(match, 2);
  const patch = group(match, 3);
  if (Option.isNone(major) || Option.isNone(minor) || Option.isNone(patch)) return Option.none();

  const prerelease = Option.match(group(match, 4), {
    onNone: () => Option.some<ReadonlyArray<string>>([]),
    onSome: (value) => parsePrerelease(value),
  });
  const build = Option.match(group(match, 5), {
    onNone: () => Option.some<ReadonlyArray<string>>([]),
    onSome: (value) => parseBuild(value),
  });
  if (Option.isNone(prerelease) || Option.isNone(build)) return Option.none();

  const parsedMajor = safeInteger(major.value);
  const parsedMinor = safeInteger(minor.value);
  const parsedPatch = safeInteger(patch.value);
  if (Option.isNone(parsedMajor) || Option.isNone(parsedMinor) || Option.isNone(parsedPatch)) {
    return Option.none();
  }

  return Option.some({
    major: parsedMajor.value,
    minor: parsedMinor.value,
    patch: parsedPatch.value,
    prerelease: prerelease.value,
    build: build.value,
  });
};

/** Formats a version back to semver text. */
export const formatVersion = (version: Semver): string => {
  const base = `${version.major}.${version.minor}.${version.patch}`;
  const prerelease = version.prerelease.length === 0 ? "" : `-${version.prerelease.join(".")}`;
  const build = version.build.length === 0 ? "" : `+${version.build.join(".")}`;
  return `${base}${prerelease}${build}`;
};

const compareIdentifier = (left: string, right: string): number => {
  const leftNumeric = numericIdentifier.test(left);
  const rightNumeric = numericIdentifier.test(right);
  if (leftNumeric && rightNumeric) {
    const leftValue = Number(left);
    const rightValue = Number(right);
    return leftValue === rightValue ? 0 : leftValue < rightValue ? -1 : 1;
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left === right ? 0 : left < right ? -1 : 1;
};

/** Compares versions by semver precedence (build metadata is ignored). */
export const compare = (left: Semver, right: Semver): number => {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;

  const leftPre = left.prerelease;
  const rightPre = right.prerelease;
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;

  const length = Math.min(leftPre.length, rightPre.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = leftPre[index];
    const rightIdentifier = rightPre[index];
    if (leftIdentifier === undefined || rightIdentifier === undefined) break;
    const ordering = compareIdentifier(leftIdentifier, rightIdentifier);
    if (ordering !== 0) return ordering;
  }
  return leftPre.length === rightPre.length ? 0 : leftPre.length < rightPre.length ? -1 : 1;
};

/** `Order` for sorting releases. */
export const SemverOrder: Order.Order<Semver> = (left, right) => {
  const ordering = compare(left, right);
  return ordering === 0 ? 0 : ordering < 0 ? -1 : 1;
};

export type Operator = ">" | ">=" | "<" | "<=" | "=";

export interface Comparator {
  readonly operator: Operator;
  readonly version: Semver;
}

/**
 * A union of comparator sets. A version satisfies a range when it satisfies
 * every comparator in at least one set. The empty set accepts any release.
 */
export interface Range {
  readonly sets: ReadonlyArray<ReadonlyArray<Comparator>>;
}

export interface RangeOptions {
  /** Allow prerelease versions to satisfy ranges without a matching prerelease bound. */
  readonly includePrerelease?: boolean | undefined;
}

const release = (major: number, minor: number, patch: number): Semver => ({
  major,
  minor,
  patch,
  prerelease: [],
  build: [],
});

const comparator = (operator: Operator, version: Semver): Comparator => ({ operator, version });

const isWildcard = (text: string): boolean => text === "*" || text === "x" || text === "X";

const partPattern = "(?:0|[1-9]\\d*|[xX*])";
const partialPattern = new RegExp(
  `^v?(${partPattern})(?:\\.(${partPattern}))?(?:\\.(${partPattern}))?(?:-([0-9A-Za-z.-]+))?(?:\\+([0-9A-Za-z.-]+))?$`,
);

interface PartialVersion {
  readonly major: number | undefined;
  readonly minor: number | undefined;
  readonly patch: number | undefined;
  readonly prerelease: ReadonlyArray<string>;
  readonly build: ReadonlyArray<string>;
  /** Number of leading numeric parts, 0 for a pure wildcard. */
  readonly precision: number;
}

const parsePart = (text: string): Option.Option<number | undefined> =>
  isWildcard(text) ? Option.some(undefined) : safeInteger(text);

const parsePartial = (text: string): Option.Option<PartialVersion> => {
  const match = partialPattern.exec(text);
  if (match === null) return Option.none();

  const majorText = group(match, 1);
  const minorText = group(match, 2);
  const patchText = group(match, 3);
  if (Option.isNone(majorText)) return Option.none();

  const major = parsePart(majorText.value);
  const minor = Option.match(minorText, {
    onNone: () => Option.some<number | undefined>(undefined),
    onSome: parsePart,
  });
  const patch = Option.match(patchText, {
    onNone: () => Option.some<number | undefined>(undefined),
    onSome: parsePart,
  });
  if (Option.isNone(major) || Option.isNone(minor) || Option.isNone(patch)) return Option.none();

  const prerelease = Option.match(group(match, 4), {
    onNone: () => Option.some<ReadonlyArray<string>>([]),
    onSome: parsePrerelease,
  });
  const build = Option.match(group(match, 5), {
    onNone: () => Option.some<ReadonlyArray<string>>([]),
    onSome: parseBuild,
  });
  if (Option.isNone(prerelease) || Option.isNone(build)) return Option.none();

  const parts = [major.value, minor.value, patch.value];
  const wildcardIndex = parts.findIndex((part) => part === undefined);
  const numericParts = (wildcardIndex === -1 ? parts : parts.slice(0, wildcardIndex)).filter(
    (part): part is number => part !== undefined,
  );

  // A wildcard hides everything after it; `1.x.3` is not a valid range.
  if (wildcardIndex !== -1 && parts.slice(wildcardIndex + 1).some((part) => part !== undefined)) {
    return Option.none();
  }

  // Prerelease bounds need a full release version to attach to.
  if (prerelease.value.length > 0 && numericParts.length !== 3) return Option.none();

  return Option.some({
    major: major.value,
    minor: minor.value,
    patch: patch.value,
    prerelease: prerelease.value,
    build: build.value,
    precision: numericParts.length,
  });
};

const atLeastRelease = (partial: PartialVersion): Semver => {
  if (partial.precision === 0) return release(0, 0, 0);
  if (partial.precision === 1) return release(partial.major ?? 0, 0, 0);
  if (partial.precision === 2) return release(partial.major ?? 0, partial.minor ?? 0, 0);
  return {
    major: partial.major ?? 0,
    minor: partial.minor ?? 0,
    patch: partial.patch ?? 0,
    prerelease: partial.prerelease,
    build: partial.build,
  };
};

const bumpMajor = (partial: PartialVersion): Semver => release((partial.major ?? 0) + 1, 0, 0);
const bumpMinor = (partial: PartialVersion): Semver =>
  release(partial.major ?? 0, (partial.minor ?? 0) + 1, 0);
const bumpPatch = (partial: PartialVersion): Semver =>
  release(partial.major ?? 0, partial.minor ?? 0, (partial.patch ?? 0) + 1);

const caretUpper = (partial: PartialVersion): Semver => {
  if (partial.precision <= 1) return bumpMajor(partial);
  if ((partial.major ?? 0) > 0) return bumpMajor(partial);
  if (partial.precision === 2) return bumpMinor(partial);
  if ((partial.minor ?? 0) > 0) return bumpMinor(partial);
  return bumpPatch(partial);
};

const expandCaret = (partial: PartialVersion): ReadonlyArray<Comparator> => {
  if (partial.precision === 0) return [];
  return [comparator(">=", atLeastRelease(partial)), comparator("<", caretUpper(partial))];
};

const expandTilde = (partial: PartialVersion): ReadonlyArray<Comparator> => {
  if (partial.precision === 0) return [];
  if (partial.precision === 1)
    return [comparator(">=", atLeastRelease(partial)), comparator("<", bumpMajor(partial))];
  return [comparator(">=", atLeastRelease(partial)), comparator("<", bumpMinor(partial))];
};

const expandExact = (partial: PartialVersion): ReadonlyArray<Comparator> => {
  switch (partial.precision) {
    case 0:
      return [];
    case 1:
      return [comparator(">=", atLeastRelease(partial)), comparator("<", bumpMajor(partial))];
    case 2:
      return [comparator(">=", atLeastRelease(partial)), comparator("<", bumpMinor(partial))];
    default:
      return [comparator("=", atLeastRelease(partial))];
  }
};

const expandOperator = (operator: Operator, partial: PartialVersion): ReadonlyArray<Comparator> => {
  if (partial.precision === 0) return [];
  if (operator === "=") return expandExact(partial);

  switch (operator) {
    case ">=":
      return [comparator(">=", atLeastRelease(partial))];
    case "<":
      return [comparator("<", atLeastRelease(partial))];
    case ">":
      if (partial.precision === 1) return [comparator(">=", bumpMajor(partial))];
      if (partial.precision === 2) return [comparator(">=", bumpMinor(partial))];
      return [comparator(">", atLeastRelease(partial))];
    case "<=":
      if (partial.precision === 1) return [comparator("<", bumpMajor(partial))];
      if (partial.precision === 2) return [comparator("<", bumpMinor(partial))];
      return [comparator("<=", atLeastRelease(partial))];
  }
};

const comparatorToken = /^(>=|<=|>|<|=|\^|~>?)?\s*(.+)$/;

const expandToken = (text: string): Option.Option<ReadonlyArray<Comparator>> => {
  if (text === "" || isWildcard(text)) return Option.some([]);

  const match = comparatorToken.exec(text);
  if (match === null) return Option.none();
  const token = group(match, 1);
  const versionText = group(match, 2);
  if (Option.isNone(versionText)) return Option.none();

  const partial = parsePartial(versionText.value);
  if (Option.isNone(partial)) return Option.none();

  const operator = Option.getOrUndefined(token);
  if (operator === "^") return Option.some(expandCaret(partial.value));
  if (operator === "~" || operator === "~>") return Option.some(expandTilde(partial.value));
  if (
    operator === ">" ||
    operator === ">=" ||
    operator === "<" ||
    operator === "<=" ||
    operator === "="
  ) {
    return Option.some(expandOperator(operator, partial.value));
  }
  return Option.some(expandExact(partial.value));
};

const hyphenPattern = /^(\S+)\s+-\s+(\S+)$/;

const expandHyphen = (text: string): Option.Option<ReadonlyArray<Comparator>> => {
  const match = hyphenPattern.exec(text);
  if (match === null) return Option.none();
  const lowerText = group(match, 1);
  const upperText = group(match, 2);
  if (Option.isNone(lowerText) || Option.isNone(upperText)) return Option.none();

  const lower = parsePartial(lowerText.value);
  const upper = parsePartial(upperText.value);
  if (Option.isNone(lower) || Option.isNone(upper)) return Option.none();

  const lowerComparator = comparator(">=", atLeastRelease(lower.value));
  if (upper.value.precision === 0) return Option.some([lowerComparator]);
  if (upper.value.precision === 1) {
    return Option.some([lowerComparator, comparator("<", bumpMajor(upper.value))]);
  }
  if (upper.value.precision === 2) {
    return Option.some([lowerComparator, comparator("<", bumpMinor(upper.value))]);
  }
  return Option.some([lowerComparator, comparator("<=", atLeastRelease(upper.value))]);
};

const parseRangeSet = (text: string): Option.Option<ReadonlyArray<Comparator>> => {
  if (text === "") return Option.none();
  const hyphen = expandHyphen(text);
  if (Option.isSome(hyphen)) return hyphen;

  const tokens = text.split(/\s+/).filter((token) => token !== "");
  if (tokens.length === 0) return Option.some([]);

  const comparators: Array<Comparator> = [];
  for (const token of tokens) {
    const expanded = expandToken(token);
    if (Option.isNone(expanded)) return Option.none();
    comparators.push(...expanded.value);
  }
  return Option.some(comparators);
};

/** Parses a node-semver style range, rejecting unknown syntax. */
export const parseRange = (text: string): Option.Option<Range> => {
  const trimmed = text.trim();
  if (trimmed === "") return Option.none();

  const sets: Array<ReadonlyArray<Comparator>> = [];
  for (const part of trimmed.split("||")) {
    const set = parseRangeSet(part.trim());
    if (Option.isNone(set)) return Option.none();
    sets.push(set.value);
  }
  return Option.some({ sets });
};

export const isVersion = (text: string): boolean => Option.isSome(parseVersion(text));
export const isRange = (text: string): boolean => Option.isSome(parseRange(text));

const testComparator = (version: Semver, comparison: Comparator): boolean => {
  const ordering = compare(version, comparison.version);
  switch (comparison.operator) {
    case ">":
      return ordering > 0;
    case ">=":
      return ordering >= 0;
    case "<":
      return ordering < 0;
    case "<=":
      return ordering <= 0;
    case "=":
      return ordering === 0;
  }
};

const prereleaseAllowed = (version: Semver, set: ReadonlyArray<Comparator>): boolean => {
  if (version.prerelease.length === 0) return true;
  return set.some(
    (comparison) =>
      comparison.version.prerelease.length > 0 &&
      comparison.version.major === version.major &&
      comparison.version.minor === version.minor &&
      comparison.version.patch === version.patch,
  );
};

/** Whether a version satisfies a parsed range. */
export const satisfies = (version: Semver, range: Range, options: RangeOptions = {}): boolean =>
  range.sets.some(
    (set) =>
      set.every((comparison) => testComparator(version, comparison)) &&
      (options.includePrerelease === true || prereleaseAllowed(version, set)),
  );

/** The highest version satisfying a range, if any. */
export const maxSatisfying = (
  versions: ReadonlyArray<Semver>,
  range: Range,
  options: RangeOptions = {},
): Option.Option<Semver> => {
  let best: Semver | undefined;
  for (const version of versions) {
    if (!satisfies(version, range, options)) continue;
    if (best === undefined || compare(version, best) > 0) best = version;
  }
  return Option.fromNullishOr(best);
};

const semverFilter = Schema.makeFilter(
  (text: string) => (isVersion(text) ? undefined : "Invalid semantic version"),
  { expected: "a semantic version such as 1.2.3" },
);

const rangeFilter = Schema.makeFilter(
  (text: string) => (isRange(text) ? undefined : "Invalid semantic version range"),
  { expected: "a semantic version range such as ^1.2.0" },
);

/** Schema string for a semantic version, branded to stop loose strings. */
export const VersionText = Schema.String.pipe(
  Schema.check(semverFilter),
  Schema.brand("VersionText"),
);
export type VersionText = typeof VersionText.Type;

/** Schema string for a semantic version range. */
export const RangeText = Schema.String.pipe(Schema.check(rangeFilter), Schema.brand("RangeText"));
export type RangeText = typeof RangeText.Type;
