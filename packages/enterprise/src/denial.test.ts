import { describe, expect, it } from "@effect/vitest";
import * as Denial from "./denial.ts";
import * as Rbac from "./rbac.ts";

describe("denial rendering", () => {
  it("renders every denial with a stable code and safe message", () => {
    const cases: ReadonlyArray<{
      readonly denial: Rbac.Denial;
      readonly code: string;
      readonly status: 401 | 403 | 500;
    }> = [
      {
        denial: Rbac.Denial.UnknownPrincipal(),
        code: Rbac.DenialCode.unknownPrincipal,
        status: 401,
      },
      {
        denial: Rbac.Denial.DisabledPrincipal(),
        code: Rbac.DenialCode.disabledPrincipal,
        status: 403,
      },
      {
        denial: Rbac.Denial.UnknownRole({ role: "secret-admin-role" }),
        code: Rbac.DenialCode.unknownRole,
        status: 500,
      },
      {
        denial: Rbac.Denial.NoMatchingGrant(),
        code: Rbac.DenialCode.noMatchingGrant,
        status: 403,
      },
      {
        denial: Rbac.Denial.ExplicitlyDenied({
          permission: "billing:secret",
          scope: "tenant/secret",
          source: "role",
          role: "secret-admin-role",
        }),
        code: Rbac.DenialCode.explicitlyDenied,
        status: 403,
      },
    ];

    for (const testCase of cases) {
      const view = Denial.renderDenial(testCase.denial);
      expect(view.code).toBe(testCase.code);
      expect(view.status).toBe(testCase.status);
      expect(view.retryable).toBe(false);
      expect(view.message.length).toBeGreaterThan(0);
      expect(view.message).not.toContain("secret");
      expect(view.message).not.toContain("alice");
      expect(view.message).not.toContain("billing");
    }
  });

  it("asks for repair only when the policy is broken", () => {
    const unknownRole = Denial.renderDenial(Rbac.Denial.UnknownRole({ role: "missing" }));
    expect(unknownRole.repair).toContain("administrator");

    const noGrant = Denial.renderDenial(Rbac.Denial.NoMatchingGrant());
    expect(noGrant.repair).toBeUndefined();
  });
});
