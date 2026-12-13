# @arona/enterprise

Governance primitives for an Arona deployment: role-based access control, SSO
identity mapping, an append-only audit log, data residency and retention policy,
and field-level encryption key references.

The package is deliberately transport- and provider-agnostic. It contains pure
policy evaluation plus Effect services with typed ports. It does not call an
identity provider, open a database, or hold key material.

## Why

Discord and Slack bots are shared infrastructure. Enterprises need to answer
three questions before a bot touches production data:

1. Who is allowed to do this, and can we prove it later?
2. Where does the data live, and how long do we keep it?
3. Which key protects this field, without copying that key into the process?

`@arona/enterprise` answers those questions with deny-by-default policies,
tamper-evident audit records and explicit ports for SSO and encryption. Storage,
identity-provider verification and key custody stay with the deployment.

## Runnable example

```ts
import { Effect, Layer } from "effect";
import { Audit, Denial, Rbac } from "@arona/enterprise";

const policy = new Rbac.PolicyDocument({
  roles: [
    new Rbac.Role({
      id: "auditor",
      grants: [new Rbac.Grant({ permission: "audit:read", scope: "tenant/acme/**" })],
      denies: [],
    }),
  ],
  principals: [
    new Rbac.Principal({
      id: "alice",
      roles: ["auditor"],
      grants: [],
      denies: [],
    }),
  ],
});

const program = Effect.gen(function* () {
  const rbac = yield* Rbac.Rbac;
  const audit = yield* Audit.AuditLog;

  const decision = yield* rbac.authorize("alice", {
    permission: "audit:read",
    scope: "tenant/acme/project/one",
  });

  const result = Rbac.Decision.$match(decision, {
    Allowed: ({ access }) => `allowed via ${access.source}`,
    Denied: ({ denial }) => Denial.renderDenial(denial).message,
  });

  const record = yield* audit.append(
    new Audit.AuditEvent({
      actor: new Audit.AuditActor({ id: "alice", kind: "user" }),
      action: "audit.read",
      resource: "tenant/acme/project/one",
      outcome: result.startsWith("allowed") ? "allow" : "deny",
      details: { permission: "audit:read" },
    }),
  );

  return { result, hash: record.hash };
}).pipe(Effect.provide(Layer.merge(Rbac.Rbac.layer(policy), Audit.layerWebCrypto)));
```

`Audit.layerWebCrypto` supplies the platform SHA-256 digest. A deployment that
wants a different digest can provide `Audit.AuditLog.layer()` on top of its own
`Digest` implementation instead.

## RBAC

- **Deny by default.** A request is allowed only when a grant matches and no
  explicit deny matches.
- **Explicit deny wins.** A principal deny or any role deny beats every grant.
- **Fail closed.** Unknown principals, disabled principals and principals that
  reference an unknown role are denied without partial evaluation.
- **Permissions** are non-empty strings. `*` matches everything; a trailing
  `:*` matches a prefix (`audit:*` matches `audit:read`).
- **Scopes** are `/`-separated. `*` matches one segment and `**` matches the
  remaining segments. Omitting a scope on a grant makes it global.
- **Compilation** rejects duplicate role and principal ids instead of letting
  the last writer win.
- **Denials** carry stable codes (`DenialCode`) plus a rendering helper that
  does not leak principals, permissions, scopes or roles.

`Rbac.Rbac` holds the compiled policy in a `Ref`. `replace` compiles first and
only swaps the policy when compilation succeeds, so a bad edit cannot half-apply.

## SSO

`Sso.OidcConfig` and `Sso.SamlConfig` describe public provider settings only:
issuer, client id, redirect URI, entity id, audience and a key id. No client
secret, certificate or private key is part of the model.

`Sso.SsoProviderShape` is the port a real adapter implements:

- `begin` builds the authorization redirect and owns state/nonce generation.
- `complete` consumes the callback and must verify state, nonce, signature,
  audience and time before returning an `ExternalIdentity`.

`Sso.makeFakeProvider` is a deterministic fake for tests and local development.
It performs no I/O, uses `sso.invalid`, and returns the same challenge for the
same login request. Never expose it in production.

`Sso.linkIdentity` maps an external identity to a principal through an ordered
allowlist:

- `email` and `emailDomain` require `emailVerified`.
- `subject` and `group` match exactly.
- No match fails with `unmapped_identity`.
- Rules that disagree about the principal fail with `ambiguous_mapping`.

`Sso.openSession` binds the link to a local session with explicit `issuedAt` and
`ttlMillis`, which keeps session tests deterministic. `sessionActive` and
`sessionRemainingMillis` make expiry explicit.

## Audit log

`Audit.AuditLog` appends immutable records. Each record contains the hash of the
previous record, and the first record uses `GENESIS_HASH`. `verify` recomputes
the whole chain, and `verifyChain` verifies a snapshot independently.

`append` applies `RedactionPolicy` before hashing, records the concrete paths it
replaced in `redactedPaths`, and freezes the resulting record. Redacting before
hashing means a redacted secret is unrecoverable by design; the chain still
proves the stored record was not edited afterwards.

`query` supports actor, action, resource, outcome and time filters plus stable
sequence-cursor pagination with a bounded page size (default 50, maximum 500).
`exportLog("json" | "ndjson")` includes hashes and is already redacted.

The in-memory log is a reference implementation. A durable deployment writes
the audit row in the same transaction as the business action, then anchors the
latest hash in storage the application cannot rewrite.

## Residency and retention

`Residency.ResidencyPolicy` lists allowed regions and a default region.
`validateResidencyPolicy`, `checkRegion`, `regionFor` and `checkPlacement` make
violations typed failures. `allowsReplication` only permits cross-region copies
when both regions are allowed and the policy enables it.

`Retention.RetentionPolicy` maps a `DataClass` to a maximum age and an action
(`delete` or `anonymize`). A record with no matching rule is retained, and the
first matching rule wins. `retentionDecision` decides one record;
`sweepRetention` groups a batch for a retention job. Deleting or anonymising the
underlying rows remains the storage layer's job.

## Field-level encryption

`FieldEncryption.KeyReference` names a key in an external KMS, Vault or HSM:
key id, version, provider, region and algorithm. It never contains raw key
material. `FieldEncryptionPolicy` maps dot-separated field paths to references;
`keyForField` returns the reference or `None`.

`FieldEncryption.FieldCipher` is the port a KMS-backed adapter implements.
`assertEnvelope` rejects ciphertext from a different key id, version or
algorithm before decryption. The package does not implement AES or key custody.

## Enterprise deployment notes

- Run the bot behind SSO and map identities to principals with an explicit
  allowlist. Do not accept a principal id from a request body.
- Keep the policy document in a reviewed, versioned store. Test changes with
  the RBAC matrix and property suites before rollout.
- Persist audit records in append-only storage with a separate writer identity.
  Publish the latest hash to an external anchor (object lock, transparency log,
  or a separate account) on a schedule.
- Treat audit reads and exports as privileged operations. The log can contain
  personal data even after field redaction.
- Enforce residency in the storage and network layer. A policy object alone does
  not stop a replica from being created in the wrong region.
- Run retention as a scheduled job with a dry-run mode, and apply legal holds
  before deletion.
- Use per-field keys or per-tenant keys where the KMS supports it. Rotate by
  writing a new key version, never by rewriting old ciphertext in place.
- Monitor denial codes and `ResidencyViolation`/`SsoError` failures. A spike in
  `rbac.unknown_role` is a policy deployment bug, not a user error.

## Threat model

**In scope**

- A stolen session must not widen access beyond its principal and roles.
- A user must not learn whether a principal, role, permission or resource
  exists from a denial response.
- An operator with application write access must not be able to edit an audit
  record without detection.
- A compromised process must not be able to read raw encryption keys from the
  policy or log.

**Out of scope**

- An attacker who can rewrite the entire audit log and its external anchor.
- A compromised KMS, identity provider or platform account.
- Malicious administrators who can change the policy document itself.
- Side channels in the host platform, storage engine or network.

**Trust boundaries**

- Policy documents are trusted configuration, reviewed like code.
- Principal ids come from the identity mapper, not from request input.
- Audit `details` may contain untrusted strings; redaction applies before
  persistence and export.
- The real SSO adapter owns protocol verification. The fakes are test doubles.
- The cipher port owns confidentiality; this package only checks references.

## Commands

```sh
vpr --filter @arona/enterprise check:types
vpr --filter @arona/enterprise check:lint
vpr --filter @arona/enterprise test
vpr --filter @arona/enterprise build
```
