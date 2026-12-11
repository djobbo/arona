import { DateTime } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatList,
  formatNumber,
  formatPercent,
  formatTime,
  isValidTimeZone,
} from "./format";

const instant = DateTime.makeUnsafe("2024-01-01T20:00:00.000Z");

describe("number formatting", () => {
  it("uses the locale's separators", () => {
    expect(formatNumber(1234.5, { locale: "de-DE" })).toBe("1.234,5");
    expect(formatNumber(1234.5, { locale: "en-US" })).toBe("1,234.5");
  });

  it("formats currency and percent", () => {
    expect(formatCurrency(1234.5, { locale: "en-US", currency: "USD" })).toBe("$1,234.50");
    expect(formatPercent(0.25, { locale: "en-US" })).toBe("25%");
  });
});

describe("date and time formatting", () => {
  it("renders the same instant as different calendar days in different zones", () => {
    expect(formatDate(instant, { locale: "en-US", timeZone: "UTC" })).toBe("Jan 1, 2024");
    expect(formatDate(instant, { locale: "en-US", timeZone: "Asia/Tokyo" })).toBe("Jan 2, 2024");
  });

  it("renders the same instant as different clock times", () => {
    expect(formatTime(instant, { locale: "en-US", timeZone: "UTC" })).toBe("8:00 PM");
    expect(formatTime(instant, { locale: "en-US", timeZone: "Asia/Tokyo" })).toBe("5:00 AM");
    expect(formatDateTime(instant, { locale: "en-US", timeZone: "Asia/Tokyo" })).toBe(
      "Jan 2, 2024, 5:00 AM",
    );
  });

  it("uses locale-aware date ordering", () => {
    expect(formatDate(instant, { locale: "de-DE", timeZone: "UTC", dateStyle: "medium" })).toBe(
      "01.01.2024",
    );
  });

  it("validates IANA zones", () => {
    expect(isValidTimeZone("Europe/Berlin")).toBe(true);
    expect(isValidTimeZone("Asia/Tokyo")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
  });
});

describe("list formatting", () => {
  it("uses the locale's conjunction", () => {
    expect(formatList(["Ada", "Grace", "Lin"], { locale: "en-US", type: "conjunction" })).toBe(
      "Ada, Grace, and Lin",
    );
    expect(formatList(["Ada", "Grace", "Lin"], { locale: "de-DE", type: "conjunction" })).toBe(
      "Ada, Grace und Lin",
    );
  });
});
