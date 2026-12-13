import { describe, expect, it } from "@effect/vitest";
import { gallery, findGalleryEntry } from "./gallery";
import {
  chunk,
  clampPage,
  clampText,
  discordLimits,
  limitsFor,
  platforms,
  slackLimits,
  withVisibleSelection,
} from "./limits";

describe("Gallery metadata", () => {
  it("lists every component with a stable unique id", () => {
    expect(gallery).toHaveLength(9);
    expect(new Set(gallery.map((entry) => entry.id)).size).toBe(gallery.length);
    for (const entry of gallery) {
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.summary.length).toBeGreaterThan(0);
      expect(entry.spec.length).toBeGreaterThan(0);
      expect(entry.platforms.length).toBeGreaterThan(0);
    }
  });

  it("targets both platforms and exposes both concrete exports", () => {
    for (const entry of gallery) {
      expect(entry.platforms).toEqual(["discord", "slack"]);
      expect(entry.discord).toBeDefined();
      expect(entry.slack).toBeDefined();
    }
  });

  it("marks the SLA countdown as durable", () => {
    expect(findGalleryEntry("sla")?.durable).toBe(true);
    expect(findGalleryEntry("pagination")?.durable).toBe(false);
    expect(findGalleryEntry("missing")).toBeUndefined();
  });

  it("documents the Slack comment gap on approval", () => {
    expect(findGalleryEntry("approval")?.note).toContain("Slack");
  });

  it("gallery platforms match the limits table", () => {
    expect([...platforms]).toEqual(["discord", "slack"]);
  });
});

describe("Platform limits", () => {
  it("keeps the documented caps ordered", () => {
    for (const platform of platforms) {
      const limits = limitsFor(platform);
      expect(limits.controlsPerGroup).toBeGreaterThan(0);
      expect(limits.groupsPerMessage).toBeGreaterThan(0);
      expect(limits.optionsPerSelect).toBeGreaterThanOrEqual(limits.controlsPerGroup);
      expect(limits.textLength).toBeGreaterThan(0);
      expect(limits.labelLength).toBeGreaterThan(0);
      expect(limits.interactionIdLength).toBeGreaterThan(0);
      expect(limits.listItemsPerMessage).toBeGreaterThan(0);
    }
    expect(discordLimits.interactionIdLength).toBe(100);
    expect(slackLimits.interactionIdLength).toBe(255);
  });

  it("clamps text within the budget", () => {
    expect(clampText("abcdef", 8)).toBe("abcdef");
    expect(clampText("abcdef", 6)).toBe("abcdef");
    expect(clampText("abcdef", 4)).toBe("abc…");
    expect(clampText("abcdef", 1)).toBe("…");
    expect(clampText("abcdef", 0)).toBe("");
  });

  it("chunks without dropping items", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
    expect(chunk([1], 0)).toEqual([[1]]);
  });

  it("keeps the selected option visible when a menu is capped", () => {
    const items = [1, 2, 3, 4, 5];
    expect(withVisibleSelection(items, 3, (item) => item === 2)).toEqual([1, 2, 3]);
    expect(withVisibleSelection(items, 3, (item) => item === 5)).toEqual([1, 2, 5]);
    expect(withVisibleSelection(items, 10, (item) => item === 5)).toEqual(items);
    expect(withVisibleSelection(items, 0, () => false)).toEqual([]);
  });

  it("clamps a page into the document", () => {
    expect(clampPage(0, 5)).toBe(1);
    expect(clampPage(-3, 5)).toBe(1);
    expect(clampPage(9, 5)).toBe(5);
    expect(clampPage(2.9, 5)).toBe(2);
    expect(clampPage(3, 0)).toBe(0);
    expect(clampPage(Number.NaN, 5)).toBe(1);
  });
});
