import { Effect } from "effect";
import { Digest } from "effect/crypto";
import { describe, expect, it } from "@effect/vitest";
import { checkIntegrity, integrityOfText, verifyArtifact } from "./integrity";
import { makeManifest } from "./testing/fixtures";

const artifact = "export const Counter = { init: () => 0 };";
const digestLayer = Digest.layerWebCrypto;

describe("artifact integrity", () => {
  it.effect("computes a sha256 integrity string", () =>
    Effect.gen(function* () {
      const integrity = yield* integrityOfText(artifact);
      expect(integrity).toMatch(/^sha256-[0-9a-f]{64}$/);
      expect(integrity).toBe(yield* integrityOfText(artifact));
    }).pipe(Effect.provide(digestLayer)),
  );

  it.effect("accepts the matching artifact", () =>
    Effect.gen(function* () {
      const integrity = yield* integrityOfText(artifact);
      const manifest = makeManifest({ integrity });
      const check = yield* verifyArtifact(manifest, artifact);
      expect(check.valid).toBe(true);
      expect(check.expected).toBe(integrity);
      expect(check.actual).toBe(integrity);
    }).pipe(Effect.provide(digestLayer)),
  );

  it.effect("detects a tampered artifact", () =>
    Effect.gen(function* () {
      const integrity = yield* integrityOfText(artifact);
      const manifest = makeManifest({ integrity });
      const tampered = yield* verifyArtifact(manifest, `${artifact}\nconsole.log("evil")`);
      expect(tampered.valid).toBe(false);
      expect(tampered.expected).toBe(integrity);
      expect(tampered.actual).not.toBe(integrity);
      expect(tampered.actual).toMatch(/^sha256-[0-9a-f]{64}$/);
    }).pipe(Effect.provide(digestLayer)),
  );

  it.effect("hashes bytes and text identically", () =>
    Effect.gen(function* () {
      const digest = yield* Digest.Digest;
      const manifest = makeManifest();
      const textCheck = yield* checkIntegrity(digest, manifest, artifact);
      const bytesCheck = yield* checkIntegrity(
        digest,
        manifest,
        new TextEncoder().encode(artifact),
      );
      expect(textCheck.actual).toBe(bytesCheck.actual);
    }).pipe(Effect.provide(digestLayer)),
  );
});
