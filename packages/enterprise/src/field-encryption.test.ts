import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as FieldEncryption from "./field-encryption.ts";

const key = new FieldEncryption.KeyReference({
  keyId: "kms/payments",
  version: 3,
  provider: "kms",
  region: "eu-west-1",
  algorithm: "AES-256-GCM",
});

const policy = new FieldEncryption.FieldEncryptionPolicy({
  rules: [
    new FieldEncryption.FieldEncryptionRule({
      path: "billing.cardNumber",
      key,
    }),
  ],
});

const envelope = (version: number): FieldEncryption.EncryptedField =>
  new FieldEncryption.EncryptedField({
    keyId: key.keyId,
    keyVersion: version,
    algorithm: key.algorithm,
    ciphertext: "Y2lwaGVydGV4dA==",
    iv: "aXY=",
    authTag: "dGFn",
  });

describe("field encryption references", () => {
  it("selects a key reference without exposing key material", () => {
    const selected = FieldEncryption.keyForField(policy, "billing.cardNumber");
    expect(Option.isSome(selected)).toBe(true);
    expect(Option.getOrUndefined(selected)?.keyId).toBe("kms/payments");
    expect(Option.isNone(FieldEncryption.keyForField(policy, "billing.cvv"))).toBe(true);

    const encoded = Schema.encodeSync(FieldEncryption.KeyReference)(key);
    expect(Object.keys(encoded).sort()).toEqual([
      "algorithm",
      "keyId",
      "provider",
      "region",
      "version",
    ]);
    expect(JSON.stringify(encoded)).not.toContain("secret");
  });

  it.effect("checks that an envelope belongs to the referenced key version", () =>
    Effect.gen(function* () {
      yield* FieldEncryption.assertEnvelope(key, envelope(3));
      const error = yield* FieldEncryption.assertEnvelope(key, envelope(2)).pipe(Effect.flip);
      expect(error.code).toBe("decrypt_failed");
    }),
  );
});
