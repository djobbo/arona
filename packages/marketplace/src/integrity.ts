import { Effect } from "effect";
import { Digest } from "effect/crypto";
import type { Manifest } from "./manifest";

/**
 * Artifact integrity is a SHA-256 digest written as `sha256-<hex>`.
 *
 * The hash is computed by Effect's `Digest` service, so the marketplace core
 * stays platform-neutral: callers provide `Digest.layerWebCrypto` (Node,
 * workers, browsers) or a test double.
 */

/** The narrow part of the `Digest` service the marketplace needs. */
export interface Hasher {
  readonly digestHex: (algorithm: Digest.Algorithm, data: Uint8Array) => Effect.Effect<string>;
}

export interface IntegrityCheck {
  readonly valid: boolean;
  readonly expected: string;
  readonly actual: string;
}

const textEncoder = new TextEncoder();

/** Turns a string or byte artifact into the bytes that are hashed. */
export const artifactBytes = (artifact: string | Uint8Array): Uint8Array =>
  typeof artifact === "string" ? textEncoder.encode(artifact) : artifact;

/** Computes the registry integrity string for artifact bytes. */
export const integrityOf = (hasher: Hasher, artifact: string | Uint8Array): Effect.Effect<string> =>
  hasher
    .digestHex(Digest.sha256, artifactBytes(artifact))
    .pipe(Effect.map((hex) => `sha256-${hex}`));

/** Compares a manifest's declared digest with the digest of an artifact. */
export const checkIntegrity = (
  hasher: Hasher,
  manifest: Manifest,
  artifact: string | Uint8Array,
): Effect.Effect<IntegrityCheck> =>
  integrityOf(hasher, artifact).pipe(
    Effect.map((actual) => ({
      valid: actual === manifest.integrity,
      expected: manifest.integrity,
      actual,
    })),
  );

/** Compares a manifest digest using the ambient `Digest` service. */
export const verifyArtifact = (
  manifest: Manifest,
  artifact: string | Uint8Array,
): Effect.Effect<IntegrityCheck, never, Digest.Digest> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return yield* checkIntegrity(digest, manifest, artifact);
  });

/** Computes an integrity string using the ambient `Digest` service. */
export const integrityOfText = (
  artifact: string | Uint8Array,
): Effect.Effect<string, never, Digest.Digest> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return yield* integrityOf(digest, artifact);
  });
