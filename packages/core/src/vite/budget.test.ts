import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  formatPreviewFailures,
  loadPreviews,
  previewFailures,
  readPreviews,
  type BudgetPreview,
} from "./budget";

describe("readPreviews", () => {
  it("reads named previews", () => {
    const preview: BudgetPreview = {
      name: "welcome",
      platform: "slack",
      payload: [{ type: "divider" }],
    };
    expect(readPreviews({ previews: [preview] })).toEqual([preview]);
  });

  it("rejects a module without a previews array", () => {
    expect(() => readPreviews({})).toThrow(/must export "previews"/);
  });

  it("rejects a preview without a known platform or name", () => {
    expect(() => readPreviews({ previews: [{ platform: "teams", payload: [] }] })).toThrow(
      /platform/,
    );
    expect(() => readPreviews({ previews: [{ name: 1, platform: "slack" }] })).toThrow(/name/);
  });
});

describe("previewFailures", () => {
  it("reports only previews that exceed their platform limit", () => {
    const failures = previewFailures([
      { name: "ok", platform: "slack", payload: [{ type: "divider" }] },
      {
        name: "too-big",
        platform: "slack",
        payload: Array.from({ length: 51 }, () => ({ type: "divider" })),
      },
      {
        name: "discord-ok",
        platform: "discord",
        payload: [{ type: 10, content: "hello" }],
      },
    ]);

    expect(failures).toHaveLength(1);
    expect(failures[0]?.name).toBe("too-big");
    expect(failures[0]?.violations[0]?.code).toBe("too-many-blocks");
    expect(formatPreviewFailures(failures)).toContain("too-big (slack)");
  });
});

describe("loadPreviews", () => {
  it("loads a previews module from the project root", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "arona-budget-"));
    try {
      writeFileSync(
        path.join(directory, "previews.mjs"),
        `export const previews = [
          { name: "welcome", platform: "slack", payload: [{ type: "divider" }] },
        ];`,
      );
      const previews = await Effect.runPromise(
        loadPreviews({ root: directory, module: "previews.mjs" }),
      );
      expect(previews).toEqual([
        { name: "welcome", platform: "slack", payload: [{ type: "divider" }] },
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("surfaces a module that is missing previews", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "arona-budget-"));
    try {
      writeFileSync(path.join(directory, "previews.mjs"), "export const nope = [];");
      await expect(
        Effect.runPromise(loadPreviews({ root: directory, module: "previews.mjs" })),
      ).rejects.toThrow(/must export "previews"/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
