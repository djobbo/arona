import { Context, Effect, Option, Schema } from "effect";

/**
 * Field-level encryption references.
 *
 * The package never handles raw key material. A rule names a key in an
 * external KMS/Vault/HSM; the cipher implementation resolves that reference
 * with the deployment's key provider and returns only ciphertext metadata.
 */

export const EncryptionAlgorithm = Schema.Literals(["AES-256-GCM"]);
export type EncryptionAlgorithm = typeof EncryptionAlgorithm.Type;

/** A reference to key material held by an external key provider. */
export class KeyReference extends Schema.Class<KeyReference, { readonly brand: unique symbol }>(
  "KeyReference",
)({
  keyId: Schema.NonEmptyString,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  provider: Schema.Literals(["kms", "vault", "hsm"]),
  region: Schema.NonEmptyString,
  algorithm: EncryptionAlgorithm,
}) {}

/** A field path and the key that must protect it. */
export class FieldEncryptionRule extends Schema.Class<
  FieldEncryptionRule,
  { readonly brand: unique symbol }
>("FieldEncryptionRule")({
  /** Dot-separated field path such as `billing.cardNumber`. */
  path: Schema.NonEmptyString,
  key: KeyReference,
}) {}

export class FieldEncryptionPolicy extends Schema.Class<
  FieldEncryptionPolicy,
  { readonly brand: unique symbol }
>("FieldEncryptionPolicy")({
  rules: Schema.Array(FieldEncryptionRule),
}) {}

/** The ciphertext envelope persisted beside the rest of the record. */
export class EncryptedField extends Schema.Class<EncryptedField, { readonly brand: unique symbol }>(
  "EncryptedField",
)({
  keyId: Schema.NonEmptyString,
  keyVersion: Schema.Int,
  algorithm: EncryptionAlgorithm,
  /** Base64 ciphertext. */
  ciphertext: Schema.NonEmptyString,
  /** Base64 initialisation vector. */
  iv: Schema.NonEmptyString,
  /** Base64 authentication tag. */
  authTag: Schema.NonEmptyString,
}) {}

export class FieldEncryptionError extends Schema.TaggedError<
  FieldEncryptionError,
  { readonly brand: unique symbol }
>()("FieldEncryptionError", {
  message: Schema.String,
  code: Schema.Literals(["key_unavailable", "decrypt_failed"]),
}) {}

/** The key selected for a field, if the policy protects it. */
export const keyForField = (
  policy: FieldEncryptionPolicy,
  path: string,
): Option.Option<KeyReference> => {
  const rule = policy.rules.find((candidate) => candidate.path === path);
  return rule === undefined ? Option.none() : Option.some(rule.key);
};

/** A cipher port implemented by the deployment's KMS-backed adapter. */
export interface FieldCipherShape {
  readonly encrypt: (
    key: KeyReference,
    plaintext: Uint8Array,
  ) => Effect.Effect<EncryptedField, FieldEncryptionError>;
  readonly decrypt: (
    key: KeyReference,
    field: EncryptedField,
  ) => Effect.Effect<Uint8Array, FieldEncryptionError>;
}

export class FieldCipher extends Context.Service<FieldCipher, FieldCipherShape>()(
  "@arona/enterprise/FieldCipher",
) {}

/**
 * Checks that an envelope belongs to the reference before decrypting. This
 * catches key rotation mistakes without exposing raw keys.
 */
export const assertEnvelope = (
  key: KeyReference,
  field: EncryptedField,
): Effect.Effect<void, FieldEncryptionError> => {
  const matches =
    field.keyId === key.keyId &&
    field.keyVersion === key.version &&
    field.algorithm === key.algorithm;
  return matches
    ? Effect.void
    : Effect.fail(
        new FieldEncryptionError({
          message: "Encrypted field does not match the referenced key version.",
          code: "decrypt_failed",
        }),
      );
};
