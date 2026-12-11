import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  pageLimit,
  tenantKeyOf,
  type AuditRecord,
} from "../schema";
import { makeStore } from "./support";

describe("bounded listing", () => {
  it("clamps page limits before they reach an adapter", () => {
    expect(pageLimit(undefined)).toBe(DEFAULT_PAGE_LIMIT);
    expect(pageLimit(0)).toBe(1);
    expect(pageLimit(-4)).toBe(1);
    expect(pageLimit(2.9)).toBe(2);
    expect(pageLimit(10_000)).toBe(MAX_PAGE_LIMIT);
  });

  it.effect("pages tenants by key with no duplicates", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const ids = Array.from(
        { length: 12 },
        (_, index) => `guild-${String(index).padStart(2, "0")}`,
      );
      for (const id of ids) {
        yield* store.install({ platform: "discord", kind: "guild", externalId: id });
      }

      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      for (let index = 0; index < 20; index += 1) {
        const page = yield* store.list({
          limit: 5,
          ...(cursor === undefined ? {} : { cursor }),
        });
        expect(page.tenants.length).toBeLessThanOrEqual(5);
        seen.push(...page.tenants.map((record) => record.tenant.externalId));
        cursor = page.cursor;
        pages += 1;
        if (cursor === undefined) break;
      }

      expect(pages).toBe(3);
      expect(seen).toEqual(ids);
      expect(new Set(seen).size).toBe(ids.length);
    }),
  );

  it.effect("pages audit entries oldest first", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const key = tenantKeyOf({ platform: "discord", kind: "guild", externalId: "acme" });
      yield* store.install({ platform: "discord", kind: "guild", externalId: "acme" });
      for (let index = 0; index < 12; index += 1) {
        yield* store.setConfigValue(key, `key.${index}`, index);
      }

      const entries: AuditRecord[] = [];
      let cursor: string | undefined;
      let pages = 0;
      for (let index = 0; index < 20; index += 1) {
        const page = yield* store.audit(key, {
          limit: 5,
          ...(cursor === undefined ? {} : { cursor }),
        });
        expect(page.entries.length).toBeLessThanOrEqual(5);
        entries.push(...page.entries);
        cursor = page.cursor;
        pages += 1;
        if (cursor === undefined) break;
      }

      expect(pages).toBe(3);
      expect(entries).toHaveLength(13);
      expect(entries.map((entry) => entry.version)).toEqual(
        Array.from({ length: 13 }, (_, index) => index + 1),
      );
      expect(entries.at(0)?.action).toBe("tenant.installed");
      expect(entries.at(-1)?.action).toBe("config.updated");
    }),
  );

  it.effect("lists nothing for an empty store", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const page = yield* store.list({ limit: 5 });
      expect(page.tenants).toEqual([]);
      expect(page.cursor).toBeUndefined();
    }),
  );
});
