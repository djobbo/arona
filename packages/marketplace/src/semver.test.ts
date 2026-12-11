import { Option } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import {
  compare,
  formatVersion,
  isRange,
  isVersion,
  maxSatisfying,
  parseRange,
  parseVersion,
  satisfies,
  type Semver,
} from "./semver";

const version = (text: string): Semver => {
  const parsed = parseVersion(text);
  if (Option.isNone(parsed)) throw new Error(`Fixture is not a version: ${text}`);
  return parsed.value;
};

const range = (text: string) => {
  const parsed = parseRange(text);
  if (Option.isNone(parsed)) throw new Error(`Fixture is not a range: ${text}`);
  return parsed.value;
};

const accepts = (text: string, constraint: string): boolean =>
  satisfies(version(text), range(constraint));

describe("semver versions", () => {
  it("parses and formats versions", () => {
    expect(formatVersion(version("1.2.3"))).toBe("1.2.3");
    expect(formatVersion(version("1.2.3-alpha.1+build.7"))).toBe("1.2.3-alpha.1+build.7");
  });

  it("rejects malformed versions", () => {
    for (const text of [
      "1",
      "1.2",
      "1.2.3.4",
      "01.2.3",
      "1.02.3",
      "1.2.03",
      "1.2.3-01",
      "v1.2.3",
    ]) {
      expect(isVersion(text), text).toBe(false);
    }
  });

  it("orders by precedence and ignores build metadata", () => {
    const ordered = [
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0",
      "1.0.1",
      "1.1.0",
      "2.0.0",
    ];
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const left = ordered[index];
      const right = ordered[index + 1];
      if (left === undefined || right === undefined) throw new Error("bad fixture");
      expect(compare(version(left), version(right))).toBe(-1);
      expect(compare(version(right), version(left))).toBe(1);
    }
    expect(compare(version("1.0.0+build.1"), version("1.0.0+build.2"))).toBe(0);
  });

  it("round-trips generated versions and is reflexive", () => {
    const identifier = fc.oneof(
      fc.integer({ min: 0, max: 20 }).map(String),
      fc.constantFrom("alpha", "beta", "rc", "x1"),
    );
    const generated = fc
      .tuple(
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 0, max: 40 }),
        fc.array(identifier, { maxLength: 3 }),
      )
      .map(([major, minor, patch, prerelease]): Semver => ({
        major,
        minor,
        patch,
        prerelease,
        build: [],
      }));

    fc.assert(
      fc.property(generated, (value) => {
        const text = formatVersion(value);
        const parsed = parseVersion(text);
        expect(Option.isSome(parsed)).toBe(true);
        if (Option.isNone(parsed)) return;
        expect(compare(parsed.value, value)).toBe(0);
        expect(compare(value, value)).toBe(0);
        expect(satisfies(value, range(`=${text}`))).toBe(true);
      }),
    );
  });
});

describe("semver ranges", () => {
  it("accepts the node-semver forms Arona publishes", () => {
    expect(accepts("1.2.3", "^1.2.3")).toBe(true);
    expect(accepts("1.9.9", "^1.2.3")).toBe(true);
    expect(accepts("2.0.0", "^1.2.3")).toBe(false);
    expect(accepts("1.2.2", "^1.2.3")).toBe(false);

    expect(accepts("1.2.9", "~1.2.3")).toBe(true);
    expect(accepts("1.3.0", "~1.2.3")).toBe(false);
    expect(accepts("1.9.0", "~1")).toBe(true);
    expect(accepts("2.0.0", "~1")).toBe(false);

    expect(accepts("0.2.9", "^0.2.3")).toBe(true);
    expect(accepts("0.3.0", "^0.2.3")).toBe(false);
    expect(accepts("0.0.3", "^0.0.3")).toBe(true);
    expect(accepts("0.0.4", "^0.0.3")).toBe(false);
    expect(accepts("0.0.9", "^0.0")).toBe(true);
    expect(accepts("0.1.0", "^0.0")).toBe(false);

    expect(accepts("1.2.9", "1.2.x")).toBe(true);
    expect(accepts("1.3.0", "1.2.x")).toBe(false);
    expect(accepts("1.9.0", "1.x")).toBe(true);
    expect(accepts("3.0.0", "1.x")).toBe(false);

    expect(accepts("1.2.0", ">=1.2 <2")).toBe(true);
    expect(accepts("2.0.0", ">=1.2 <2")).toBe(false);
    expect(accepts("1.3.0", ">1.2")).toBe(true);
    expect(accepts("1.2.9", ">1.2")).toBe(false);
    expect(accepts("1.2.0", "<=1.2")).toBe(true);
    expect(accepts("1.2.9", "<=1.2")).toBe(true);
    expect(accepts("1.3.0", "<=1.2")).toBe(false);

    expect(accepts("1.2.3", "1.2.3 - 2.3.4")).toBe(true);
    expect(accepts("2.3.4", "1.2.3 - 2.3.4")).toBe(true);
    expect(accepts("2.3.5", "1.2.3 - 2.3.4")).toBe(false);
    expect(accepts("2.9.0", "1.2 - 2")).toBe(true);
    expect(accepts("3.0.0", "1.2 - 2")).toBe(false);

    expect(accepts("1.0.0", "^1 || ^3")).toBe(true);
    expect(accepts("3.4.0", "^1 || ^3")).toBe(true);
    expect(accepts("2.0.0", "^1 || ^3")).toBe(false);
    expect(accepts("9.9.9", "*")).toBe(true);
  });

  it("excludes prereleases unless a bound names them", () => {
    expect(accepts("1.2.3-beta.1", "^1.2.0")).toBe(false);
    expect(accepts("1.2.3-beta.2", "^1.2.3-beta.1")).toBe(true);
    expect(accepts("1.2.3-beta.1", ">=1.0.0")).toBe(false);
    expect(accepts("1.2.3-beta.1", ">=1.0.0-0")).toBe(false);
    expect(satisfies(version("1.3.0-beta.1"), range("^1.0.0"), { includePrerelease: true })).toBe(
      true,
    );
  });

  it("rejects malformed ranges", () => {
    for (const text of ["", "one", "^1.2.3.4", ">=01.0.0", "1.x.3", ">= ", "~ 1", "1.0.0 ||"]) {
      expect(isRange(text), text).toBe(false);
    }
  });

  it("picks the highest satisfying version", () => {
    const versions = ["1.0.0", "1.4.2", "1.5.0-rc.1", "2.0.0"].map(version);
    const picked = maxSatisfying(versions, range("^1.0.0"));
    expect(Option.isSome(picked)).toBe(true);
    expect(Option.match(picked, { onNone: () => "", onSome: formatVersion })).toBe("1.4.2");

    const none = maxSatisfying(versions, range("^3.0.0"));
    expect(Option.isNone(none)).toBe(true);

    const including = maxSatisfying(versions, range("^1.0.0"), { includePrerelease: true });
    expect(Option.match(including, { onNone: () => "", onSome: formatVersion })).toBe("1.5.0-rc.1");
  });

  it("compares antisymmetrically for generated versions", () => {
    const generated = fc
      .tuple(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
      )
      .map(([major, minor, patch]): Semver => ({ major, minor, patch, prerelease: [], build: [] }));
    fc.assert(
      fc.property(generated, generated, (left, right) => {
        const forward = compare(left, right);
        const backward = compare(right, left);
        expect(Math.sign(forward) + Math.sign(backward)).toBe(0);
      }),
    );
  });
});
