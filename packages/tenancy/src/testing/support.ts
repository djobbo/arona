import { Effect } from "effect";
import type { TenantContext } from "../resolver";
import type { TenantRecord } from "../schema";
import { MemoryTenancy, type TenantStoreShape } from "../store";

/** A fixed clock so versions and audit timestamps are deterministic. */
export const TEST_NOW = 1_000;

/** Builds an isolated in-process store for one test. */
export const makeStore = (
  options: { readonly attempts?: number } = {},
): Effect.Effect<TenantStoreShape> =>
  MemoryTenancy.make({
    clock: () => TEST_NOW,
    ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
  });

/** The layer form for tests that exercise `withTenant`. */
export const testLayer = (options: { readonly attempts?: number } = {}) =>
  MemoryTenancy.layer({
    clock: () => TEST_NOW,
    ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
  });

/** The context an installed record resolves from. */
export const contextOf = (record: TenantRecord): TenantContext => ({
  platform: record.tenant.platform,
  kind: record.tenant.kind,
  externalId: record.tenant.externalId,
});

/** Installs a Discord guild tenant. */
export const installGuild = (store: TenantStoreShape, externalId: string, name?: string) =>
  store.install({
    platform: "discord",
    kind: "guild",
    externalId,
    ...(name === undefined ? {} : { name }),
  });
