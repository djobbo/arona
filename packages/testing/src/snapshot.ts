import { Effect, Schema } from "effect";
import { isJsonObject } from "./json";
import { SnapshotMismatchError, snapshotMismatch } from "./error";

/** How id-like strings are replaced in a stable snapshot. */
export interface StableSnapshotOptions {
  /** Prefix used for generated labels. Defaults to `id`. */
  readonly label?: string | undefined;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const aronaInteraction = /^ar1\.[A-Za-z0-9_-]+\.[0-9a-z]+\..+$/s;
const snowflake = /^\d{17,20}$/;
const generatedId = /^[A-Za-z0-9][A-Za-z0-9_-]*-\d+$/;
const unixTimestamp = /^\d{10,13}$/;

const looksVolatile = (value: string): boolean =>
  uuid.test(value) ||
  aronaInteraction.test(value) ||
  snowflake.test(value) ||
  unixTimestamp.test(value) ||
  generatedId.test(value);

/**
 * Replaces host-generated ids and timestamps with ordered labels.
 *
 * IDs are compared by first appearance, so the same tree shape produces the
 * same stable snapshot even when session ids and message timestamps differ
 * between runs. Object keys are still sorted separately by `canonicalize`.
 */
export const stableSnapshot = (
  value: Schema.Json,
  options: StableSnapshotOptions = {},
): Schema.Json => {
  const labels = new Map<string, string>();
  const label = options.label ?? "id";
  const stable = (current: Schema.Json): Schema.Json => {
    if (typeof current === "string") {
      if (!looksVolatile(current)) return current;
      const existing = labels.get(current);
      if (existing !== undefined) return existing;
      const next = `${label}-${labels.size + 1}`;
      labels.set(current, next);
      return next;
    }
    if (Array.isArray(current)) return current.map(stable);
    if (!isJsonObject(current)) return current;
    const out: Record<string, Schema.Json> = {};
    for (const [key, child] of Object.entries(current)) out[key] = stable(child);
    return out;
  };
  return stable(value);
};

/** Sorts object keys recursively so two equal payloads serialize identically. */
export const canonicalize = (value: Schema.Json): Schema.Json => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isJsonObject(value)) return value;
  const out: Record<string, Schema.Json> = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = canonicalize(value[key] ?? null);
  }
  return out;
};

/** A stable, human-readable rendering of a payload. */
export const snapshotText = (value: Schema.Json): string =>
  JSON.stringify(canonicalize(value), null, 2);

interface DiffLine {
  readonly sign: " " | "-" | "+";
  readonly text: string;
}

const linesOf = (text: string): ReadonlyArray<string> => text.split("\n");

const lcsTable = (
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<number>> => {
  const table: Array<Array<number>> = Array.from({ length: left.length + 1 }, () =>
    Array.from({ length: right.length + 1 }, () => 0),
  );
  for (let leftIndex = left.length - 1; leftIndex >= 0; leftIndex -= 1) {
    for (let rightIndex = right.length - 1; rightIndex >= 0; rightIndex -= 1) {
      const row = table[leftIndex];
      const nextRow = table[leftIndex + 1];
      if (row === undefined || nextRow === undefined) continue;
      row[rightIndex] =
        left[leftIndex] === right[rightIndex]
          ? (nextRow[rightIndex + 1] ?? 0) + 1
          : Math.max(nextRow[rightIndex] ?? 0, row[rightIndex + 1] ?? 0);
    }
  }
  return table;
};

/**
 * A small unified line diff.
 *
 * Platform payloads are JSON, so a line diff over pretty-printed snapshots is
 * readable in a terminal and does not need a formatting dependency.
 */
export const diffSnapshots = (expected: Schema.Json, actual: Schema.Json): string => {
  const expectedLines = linesOf(snapshotText(expected));
  const actualLines = linesOf(snapshotText(actual));
  const table = lcsTable(expectedLines, actualLines);
  const out: Array<DiffLine> = [];
  let left = 0;
  let right = 0;
  while (left < expectedLines.length && right < actualLines.length) {
    if (expectedLines[left] === actualLines[right]) {
      out.push({ sign: " ", text: expectedLines[left] ?? "" });
      left += 1;
      right += 1;
      continue;
    }
    const skipExpected = table[left + 1]?.[right] ?? 0;
    const skipActual = table[left]?.[right + 1] ?? 0;
    if (skipExpected >= skipActual) {
      out.push({ sign: "-", text: expectedLines[left] ?? "" });
      left += 1;
    } else {
      out.push({ sign: "+", text: actualLines[right] ?? "" });
      right += 1;
    }
  }
  while (left < expectedLines.length) {
    out.push({ sign: "-", text: expectedLines[left] ?? "" });
    left += 1;
  }
  while (right < actualLines.length) {
    out.push({ sign: "+", text: actualLines[right] ?? "" });
    right += 1;
  }
  return out.map((line) => `${line.sign} ${line.text}`).join("\n");
};

/**
 * Compares two payloads after stabilizing ids and sorting keys.
 *
 * The error carries the raw expected and actual values plus a readable diff,
 * so a failing test reports both the semantic and the textual difference.
 */
export const expectSnapshot = (
  expected: Schema.Json,
  actual: Schema.Json,
  options: StableSnapshotOptions = {},
): Effect.Effect<void, SnapshotMismatchError> => {
  const stableExpected = canonicalize(stableSnapshot(expected, options));
  const stableActual = canonicalize(stableSnapshot(actual, options));
  if (JSON.stringify(stableExpected) === JSON.stringify(stableActual)) {
    return Effect.void;
  }
  return Effect.fail(
    snapshotMismatch(
      "The platform payload did not match the recorded snapshot",
      diffSnapshots(stableExpected, stableActual),
      stableExpected,
      stableActual,
    ),
  );
};
