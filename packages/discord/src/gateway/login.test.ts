import { MachineTest } from "@typeonce/effect-machine/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { loginMachine, loginModel } from "./login";

describe("gateway login lifecycle", () => {
  it("passes the effect-machine model check", () => {
    const report = Effect.runSync(MachineTest.check(loginModel));
    expect(report.ok, MachineTest.formatCheckReport(report)).toBe(true);
  });

  it("allows retry after failure and rejects login after destroy", () => {
    expect(loginMachine.edges).toContainEqual({
      from: "failed",
      event: "login",
      to: "connecting",
    });
    expect(loginMachine.edges.some((edge) => edge.from === "ready" && edge.event === "login")).toBe(
      false,
    );
    expect(
      loginMachine.edges.some((edge) => edge.from === "destroyed" && edge.event === "login"),
    ).toBe(false);
  });
});
