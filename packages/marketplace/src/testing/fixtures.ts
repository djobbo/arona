import { Schema } from "effect";
import { Manifest } from "../manifest";

/**
 * Manifest fixtures for the marketplace tests. Tests describe only the fields
 * they care about; everything else comes from a valid baseline.
 */

export type ManifestOverrides = Readonly<Record<string, unknown>>;

export const baseManifestInput: Readonly<Record<string, unknown>> = {
  name: "@arona/counter",
  kind: "component",
  version: "1.2.3",
  description: "A counter component for Arona hosts",
  compatibility: { arona: ">=0.0.1 <1.0.0" },
  entry: "./dist/index.js",
  permissions: ["interactions", "storage"],
  pricing: {
    model: "one-time",
    currency: "USD",
    amountMinor: 1200,
    revenueShareBps: 8000,
  },
  publisher: { id: "arona", name: "Arona" },
  integrity: `sha256-${"a".repeat(64)}`,
  keywords: ["counter", "example"],
};

export const manifestInput = (overrides: ManifestOverrides = {}): ManifestOverrides => ({
  ...baseManifestInput,
  ...overrides,
});

export const makeManifest = (overrides: ManifestOverrides = {}): Manifest =>
  Schema.decodeUnknownSync(Manifest)(manifestInput(overrides));

/** A manifest at another name/version with the same baseline metadata. */
export const versionedManifest = (
  name: string,
  version: string,
  overrides: ManifestOverrides = {},
): Manifest =>
  makeManifest({
    ...overrides,
    name,
    version,
  });
