import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as Sso from "./sso.ts";

const oidcConfig = new Sso.OidcConfig({
  providerId: "acme-oidc",
  protocol: "oidc",
  issuer: "https://issuer.invalid",
  clientId: "arona",
  redirectUri: "https://app.invalid/sso/callback",
  scopes: ["openid", "email", "profile"],
});

const samlConfig = new Sso.SamlConfig({
  providerId: "acme-saml",
  protocol: "saml",
  entityId: "https://app.invalid/saml/metadata",
  ssoEndpoint: "https://idp.invalid/saml/sso",
  audience: "https://app.invalid",
  signingKeyId: "key-2026-01",
});

const alice = new Sso.ExternalIdentity({
  providerId: "acme-oidc",
  subject: "subject-alice",
  email: "alice@example.com",
  emailVerified: true,
  displayName: "Alice",
  groups: ["engineering", "auditors"],
});

const bob = new Sso.ExternalIdentity({
  providerId: "acme-saml",
  subject: "subject-bob",
  email: "bob@example.com",
  emailVerified: true,
  displayName: "Bob",
  groups: ["operations"],
});

const oidc = Sso.makeFakeProvider({
  config: oidcConfig,
  identities: [new Sso.FakeIdentity({ code: "code-alice", identity: alice })],
});

const saml = Sso.makeFakeProvider({
  config: samlConfig,
  identities: [new Sso.FakeIdentity({ code: "assertion-bob", identity: bob })],
});

const rule = (
  claim: "email" | "emailDomain" | "subject" | "group",
  value: string,
  principalId: string,
  roles: ReadonlyArray<string>,
): Sso.IdentityMappingRule =>
  new Sso.IdentityMappingRule({
    providerId: alice.providerId,
    claim,
    value,
    principalId,
    roles,
  });

describe("deterministic SSO fakes", () => {
  it.effect("builds the same OIDC challenge without calling the provider", () =>
    Effect.gen(function* () {
      const request = new Sso.LoginRequest({ providerId: "acme-oidc" });
      const first = yield* oidc.begin(request);
      const second = yield* oidc.begin(request);

      expect(first).toEqual(second);
      expect(first.protocol).toBe("oidc");
      expect(first.authorizationUrl).toContain("https://sso.invalid/oidc/authorize");
      expect(first.authorizationUrl).toContain("provider_id=acme-oidc");
      expect(first.nonce).toBe("fake.nonce.acme-oidc");

      const identity = yield* oidc.complete(
        Sso.SsoCallback.Oidc({ state: first.state, code: "code-alice" }),
      );
      expect(identity.subject).toBe("subject-alice");
      expect(identity.email).toBe("alice@example.com");
    }),
  );

  it.effect("fails an unknown code, a wrong state, or the wrong protocol", () =>
    Effect.gen(function* () {
      const challenge = yield* oidc.begin(new Sso.LoginRequest({ providerId: "acme-oidc" }));

      const unknown = yield* oidc
        .complete(Sso.SsoCallback.Oidc({ state: challenge.state, code: "missing" }))
        .pipe(Effect.flip);
      expect(unknown.code).toBe("unknown_code");

      const badState = yield* oidc
        .complete(Sso.SsoCallback.Oidc({ state: "forged", code: "code-alice" }))
        .pipe(Effect.flip);
      expect(badState.code).toBe("invalid_callback");

      const wrongProtocol = yield* oidc
        .complete(Sso.SsoCallback.Saml({ state: challenge.state, assertion: "assertion-bob" }))
        .pipe(Effect.flip);
      expect(wrongProtocol.code).toBe("provider_mismatch");

      const wrongProvider = yield* oidc
        .begin(new Sso.LoginRequest({ providerId: "acme-saml" }))
        .pipe(Effect.flip);
      expect(wrongProvider.code).toBe("provider_mismatch");
    }),
  );

  it.effect("runs the SAML fake with a relay state and assertion", () =>
    Effect.gen(function* () {
      const challenge = yield* saml.begin(new Sso.LoginRequest({ providerId: "acme-saml" }));
      expect(challenge.protocol).toBe("saml");
      expect(challenge.authorizationUrl).toContain("https://sso.invalid/saml/authorize");
      expect(challenge.nonce).toBeUndefined();

      const identity = yield* saml.complete(
        Sso.SsoCallback.Saml({ state: challenge.state, assertion: "assertion-bob" }),
      );
      expect(identity.displayName).toBe("Bob");
    }),
  );
});

describe("identity mapping", () => {
  it.effect("maps a verified email and unions roles from matching rules", () =>
    Effect.gen(function* () {
      const link = yield* Sso.linkIdentity(
        [
          rule("email", "ALICE@example.com", "alice", ["reader"]),
          rule("group", "auditors", "alice", ["auditor"]),
        ],
        alice,
      );
      expect(link.principalId).toBe("alice");
      expect(link.roles).toEqual(["reader", "auditor"]);
      expect(link.email).toBe("alice@example.com");
    }),
  );

  it.effect("maps an email domain only when the email is verified", () =>
    Effect.gen(function* () {
      const domainRule = rule("emailDomain", "example.com", "alice", ["reader"]);
      const linked = yield* Sso.linkIdentity([domainRule], alice);
      expect(linked.principalId).toBe("alice");

      const unverified = new Sso.ExternalIdentity({
        providerId: "acme-oidc",
        subject: "subject-alice",
        email: "alice@example.com",
        emailVerified: false,
        groups: [],
      });
      const error = yield* Sso.linkIdentity([domainRule], unverified).pipe(Effect.flip);
      expect(error.code).toBe("unmapped_identity");
    }),
  );

  it.effect("fails closed for unknown identities and contradictory rules", () =>
    Effect.gen(function* () {
      const unknown = yield* Sso.linkIdentity([], alice).pipe(Effect.flip);
      expect(unknown.code).toBe("unmapped_identity");

      const ambiguous = yield* Sso.linkIdentity(
        [
          rule("email", "alice@example.com", "alice", ["reader"]),
          rule("group", "auditors", "someone-else", ["auditor"]),
        ],
        alice,
      ).pipe(Effect.flip);
      expect(ambiguous.code).toBe("ambiguous_mapping");

      const otherProvider = yield* Sso.linkIdentity(
        [rule("subject", "subject-alice", "alice", [])],
        bob,
      ).pipe(Effect.flip);
      expect(otherProvider.code).toBe("unmapped_identity");
    }),
  );

  it("binds a mapped identity to a session with an explicit lifetime", () => {
    const link = new Sso.IdentityLink({
      principalId: "alice",
      providerId: "acme-oidc",
      subject: "subject-alice",
      roles: ["reader"],
      email: "alice@example.com",
    });
    const session = Sso.openSession(link, {
      sessionId: "session-alice",
      issuedAt: 1_000,
      ttlMillis: 500,
    });

    expect(session.link).toBe(link);
    expect(Sso.sessionActive(session, 1_499)).toBe(true);
    expect(Sso.sessionActive(session, 1_500)).toBe(false);
    expect(Sso.sessionRemainingMillis(session, 1_400)).toBe(100);
    expect(Sso.sessionRemainingMillis(session, 2_000)).toBe(0);
  });
});
