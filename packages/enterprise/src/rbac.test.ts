import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as Rbac from "./rbac.ts";

const grant = (permission: string, scope?: string): Rbac.Grant =>
  new Rbac.Grant({
    permission,
    ...(scope === undefined ? {} : { scope }),
  });

const role = (
  id: string,
  grants: ReadonlyArray<Rbac.Grant>,
  denies: ReadonlyArray<Rbac.Grant> = [],
): Rbac.Role => new Rbac.Role({ id, grants, denies });

const principal = (
  id: string,
  roles: ReadonlyArray<string>,
  grants: ReadonlyArray<Rbac.Grant> = [],
  denies: ReadonlyArray<Rbac.Grant> = [],
  enabled?: boolean,
): Rbac.Principal =>
  new Rbac.Principal({
    id,
    roles,
    grants,
    denies,
    ...(enabled === undefined ? {} : { enabled }),
  });

const document = (
  roles: ReadonlyArray<Rbac.Role>,
  principals: ReadonlyArray<Rbac.Principal>,
): Rbac.PolicyDocument => new Rbac.PolicyDocument({ roles, principals });

const compile = (value: Rbac.PolicyDocument): Rbac.CompiledPolicy =>
  Effect.runSync(Rbac.compilePolicy(value));

const outcome = (decision: Rbac.Decision): string =>
  Rbac.Decision.$match(decision, {
    Allowed: ({ access }) => `allow:${access.source}`,
    Denied: ({ denial }) => Rbac.denialCode(denial),
  });

describe("RBAC evaluation", () => {
  it("denies by default when there is no matching grant", () => {
    const policy = compile(
      document([role("reader", [grant("audit:read")])], [principal("alice", ["reader"])]),
    );
    expect(outcome(Rbac.evaluate(policy, "alice", { permission: "audit:write" }))).toBe(
      Rbac.DenialCode.noMatchingGrant,
    );
    expect(outcome(Rbac.evaluate(policy, "nobody", { permission: "audit:read" }))).toBe(
      Rbac.DenialCode.unknownPrincipal,
    );
  });

  it("denies a disabled principal even when a role grants access", () => {
    const policy = compile(
      document([role("admin", [grant("*")])], [principal("alice", ["admin"], [], [], false)]),
    );
    expect(outcome(Rbac.evaluate(policy, "alice", { permission: "audit:read" }))).toBe(
      Rbac.DenialCode.disabledPrincipal,
    );
  });

  it("allows direct and role grants and reports the source", () => {
    const policy = compile(
      document(
        [role("reader", [grant("audit:read")])],
        [principal("alice", ["reader"], [grant("billing:read")])],
      ),
    );
    expect(outcome(Rbac.evaluate(policy, "alice", { permission: "audit:read" }))).toBe(
      "allow:role",
    );
    expect(outcome(Rbac.evaluate(policy, "alice", { permission: "billing:read" }))).toBe(
      "allow:direct",
    );
  });

  it("lets an explicit deny beat every grant", () => {
    const policy = compile(
      document(
        [role("admin", [grant("audit:read")])],
        [principal("alice", ["admin"], [grant("audit:read")], [grant("audit:read", "tenant/a")])],
      ),
    );
    const decision = Rbac.evaluate(policy, "alice", {
      permission: "audit:read",
      scope: "tenant/a",
    });
    expect(outcome(decision)).toBe(Rbac.DenialCode.explicitlyDenied);
    Rbac.Decision.$match(decision, {
      Allowed: () => {
        throw new Error("expected a denial");
      },
      Denied: ({ denial }) => {
        Rbac.Denial.$match(denial, {
          ExplicitlyDenied: (value) => {
            expect(value.source).toBe("direct");
            expect(value.role).toBeUndefined();
          },
          UnknownPrincipal: () => {
            throw new Error("expected an explicit deny");
          },
          DisabledPrincipal: () => {
            throw new Error("expected an explicit deny");
          },
          UnknownRole: () => {
            throw new Error("expected an explicit deny");
          },
          NoMatchingGrant: () => {
            throw new Error("expected an explicit deny");
          },
        });
      },
    });
  });

  it("fails closed when a role assignment refers to an unknown role", () => {
    const policy = compile(
      document([role("reader", [grant("audit:read")])], [principal("alice", ["missing"])]),
    );
    expect(outcome(Rbac.evaluate(policy, "alice", { permission: "audit:read" }))).toBe(
      Rbac.DenialCode.unknownRole,
    );
  });

  it("matches permission prefixes and hierarchical scopes", () => {
    const policy = compile(
      document(
        [
          role("tenant-auditor", [grant("audit:*", "tenant/*")]),
          role("global-reader", [grant("billing:read", "tenant/**")]),
        ],
        [principal("alice", ["tenant-auditor", "global-reader"])],
      ),
    );
    const allowed = (permission: string, scope: string) =>
      outcome(Rbac.evaluate(policy, "alice", { permission, scope }));
    expect(allowed("audit:read", "tenant/a")).toBe("allow:role");
    expect(allowed("audit:write", "tenant/a/project/x")).toBe(Rbac.DenialCode.noMatchingGrant);
    expect(allowed("billing:read", "tenant/a/project/x")).toBe("allow:role");
    expect(allowed("billing:read", "tenant/a")).toBe("allow:role");
    expect(allowed("billing:write", "tenant/a")).toBe(Rbac.DenialCode.noMatchingGrant);
  });

  it("rejects duplicate role and principal ids at compile time", () => {
    const duplicateRole = document(
      [role("reader", []), role("reader", [])],
      [principal("alice", [])],
    );
    const roleError = Effect.runSync(Rbac.compilePolicy(duplicateRole).pipe(Effect.flip));
    expect(roleError.code).toBe("duplicate_role");

    const duplicatePrincipal = document(
      [role("reader", [])],
      [principal("alice", []), principal("alice", [])],
    );
    const principalError = Effect.runSync(Rbac.compilePolicy(duplicatePrincipal).pipe(Effect.flip));
    expect(principalError.code).toBe("duplicate_principal");
  });
});

describe("RBAC service", () => {
  it.effect("requires a permission and fails with a typed denial", () => {
    const layer = Rbac.Rbac.layer(
      document([role("reader", [grant("audit:read")])], [principal("alice", ["reader"])]),
    );
    return Effect.gen(function* () {
      const rbac = yield* Rbac.Rbac;
      const access = yield* rbac.require("alice", { permission: "audit:read" });
      expect(access.source).toBe("role");

      const error = yield* rbac.require("alice", { permission: "audit:write" }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(Rbac.AccessDenied);
      expect(error.reason).toBe(Rbac.DenialCode.noMatchingGrant);
      expect(error.message).toBe("Access denied.");
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not expose mutable authorization state", () =>
    Effect.gen(function* () {
      const rbac = yield* Rbac.Rbac;
      const snapshot = yield* rbac.policy;
      (snapshot.roles[0]?.grants as Array<ReturnType<typeof grant>> | undefined)?.push(
        grant("audit:write"),
      );

      expect(outcome(yield* rbac.authorize("alice", { permission: "audit:write" }))).toBe(
        Rbac.DenialCode.noMatchingGrant,
      );
    }).pipe(
      Effect.provide(
        Rbac.Rbac.layer(
          document([role("reader", [grant("audit:read")])], [principal("alice", ["reader"])]),
        ),
      ),
    ),
  );

  it.effect("replaces a policy only after it compiles", () =>
    Effect.gen(function* () {
      const rbac = yield* Rbac.Rbac;
      expect(outcome(yield* rbac.authorize("alice", { permission: "audit:write" }))).toBe(
        Rbac.DenialCode.noMatchingGrant,
      );

      yield* rbac.replace(document([role("admin", [grant("*")])], [principal("alice", ["admin"])]));
      expect(outcome(yield* rbac.authorize("alice", { permission: "audit:write" }))).toBe(
        "allow:role",
      );

      const invalid = document(
        [role("admin", []), role("admin", [])],
        [principal("alice", ["admin"])],
      );
      const error = yield* rbac.replace(invalid).pipe(Effect.flip);
      expect(error.code).toBe("duplicate_role");
      expect(outcome(yield* rbac.authorize("alice", { permission: "audit:write" }))).toBe(
        "allow:role",
      );
    }).pipe(
      Effect.provide(
        Rbac.Rbac.layer(
          document([role("reader", [grant("audit:read")])], [principal("alice", ["reader"])]),
        ),
      ),
    ),
  );
});

const MatrixInput = Schema.Struct({
  requestScope: Schema.Literals(["tenant/a", "tenant/a/project/x"]),
  grantScope: Schema.Literals(["tenant/*", "tenant/**", "tenant/a", "tenant/b"]),
  roleGrant: Schema.Boolean,
  directGrant: Schema.Boolean,
  deny: Schema.Boolean,
});

const scopeMatches = (pattern: string, scope: string): boolean => {
  if (pattern === "tenant/*") return scope === "tenant/a";
  if (pattern === "tenant/**") return true;
  return pattern === scope;
};

describe("RBAC property", () => {
  it.effect.prop("explicit denies win and missing grants deny", [MatrixInput], ([input]) =>
    Effect.gen(function* () {
      const grants = input.roleGrant ? [grant("audit:read", input.grantScope)] : [];
      const direct = input.directGrant ? [grant("audit:read", input.grantScope)] : [];
      const denies = input.deny ? [grant("audit:read", input.requestScope)] : [];
      const policy = yield* Rbac.compilePolicy(
        document([role("reader", grants, denies)], [principal("alice", ["reader"], direct)]),
      );
      const decision = Rbac.evaluate(policy, "alice", {
        permission: "audit:read",
        scope: input.requestScope,
      });

      if (input.deny) {
        expect(outcome(decision)).toBe(Rbac.DenialCode.explicitlyDenied);
        return;
      }

      const scopeMatchesRequest = scopeMatches(input.grantScope, input.requestScope);
      const expected =
        input.directGrant && scopeMatchesRequest
          ? "allow:direct"
          : input.roleGrant && scopeMatchesRequest
            ? "allow:role"
            : Rbac.DenialCode.noMatchingGrant;
      expect(outcome(decision)).toBe(expected);
    }),
  );
});
