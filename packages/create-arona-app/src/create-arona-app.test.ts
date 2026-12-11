import { describe, expect, it } from "vite-plus/test";
import { aliasNotice } from "./notice";

describe("create-arona-app compatibility entry", () => {
  it("points users at the unified command", () => {
    expect(aliasNotice).toContain("arona create");
    expect(aliasNotice).toContain("create-arona-app");
  });
});
