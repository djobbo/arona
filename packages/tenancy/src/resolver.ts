import { Effect, Layer, Option, Schema } from "effect";
import {
  tenantNotFound,
  tenantNotResolved,
  type TenancyStoreError,
  type TenantNotFound,
  type TenantNotResolved,
} from "./errors";
import {
  tenantKeyOf,
  TenantKind,
  TenantPlatform,
  type TenantKey,
  type TenantRecord,
} from "./schema";
import { makeTenantScope, TenantScope, type TenantScopeShape } from "./scope";
import { TenantStore } from "./store";

/**
 * The normalized context every Arona interaction or message can produce.
 *
 * Discord maps `guildId` to `externalId`; Slack maps `teamId`. The platform and
 * kind are explicit so a key never depends on which field a caller happened to
 * pass.
 */
export const TenantContext = Schema.Struct({
  platform: TenantPlatform,
  kind: TenantKind,
  externalId: Schema.NonEmptyString,
  /** The user or member who triggered the interaction. */
  actor: Schema.optional(Schema.NonEmptyString),
});
export type TenantContext = typeof TenantContext.Type;

/** Input from a Discord interaction or message. */
export interface DiscordTenantInput {
  readonly guildId?: string | undefined;
  readonly userId?: string | undefined;
}

/** Input from a Slack interaction or message. */
export interface SlackTenantInput {
  readonly teamId?: string | undefined;
  readonly userId?: string | undefined;
}

/**
 * Builds a tenant context from a Discord guild.
 *
 * Returns `None` for a direct message: Arona never resolves tenant policy from
 * a DM, because there is no container that owns it.
 */
export const tenantFromDiscord = (
  input: DiscordTenantInput,
): Option.Option<TenantContext> => {
  const guildId = input.guildId;
  if (!Schema.is(Schema.NonEmptyString)(guildId)) return Option.none();
  return Option.some({
    platform: "discord",
    kind: "guild",
    externalId: guildId,
    ...(input.userId === undefined ? {} : { actor: input.userId }),
  });
};

/** Builds a tenant context from a Slack workspace (team) id. */
export const tenantFromSlack = (input: SlackTenantInput): Option.Option<TenantContext> => {
  const teamId = input.teamId;
  if (!Schema.is(Schema.NonEmptyString)(teamId)) return Option.none();
  return Option.some({
    platform: "slack",
    kind: "workspace",
    externalId: teamId,
    ...(input.userId === undefined ? {} : { actor: input.userId }),
  });
};

/** The canonical key for a context. */
export const tenantKeyFor = (context: TenantContext): TenantKey => tenantKeyOf(context);

/**
 * Loads the tenant an interaction belongs to.
 *
 * The caller supplies the platform context; the store is the only source of
 * tenant policy. A missing record is `TenantNotFound`, never a fallback tenant.
 */
export const resolveTenant = (
  context: TenantContext,
): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound, TenantStore> =>
  Effect.gen(function* () {
    const store = yield* TenantStore;
    const key = tenantKeyFor(context);
    const found = yield* store.get(key);
    if (Option.isNone(found)) return yield* tenantNotFound(key);
    return found.value;
  });

/**
 * Resolves a Discord guild and fails with a repair hint for DMs.
 *
 * This is the function a Discord interaction handler calls: it turns a raw
 * `guild_id` into tenant policy without leaking an `Option` into the handler.
 */
export const resolveDiscordTenant = (
  input: DiscordTenantInput,
): Effect.Effect<
  TenantRecord,
  TenancyStoreError | TenantNotFound | TenantNotResolved,
  TenantStore
> =>
  Option.match(tenantFromDiscord(input), {
    onNone: () => Effect.fail(tenantNotResolved("discord", "direct-message")),
    onSome: resolveTenant,
  });

/** Resolves a Slack workspace and fails with a repair hint when no team id is present. */
export const resolveSlackTenant = (
  input: SlackTenantInput,
): Effect.Effect<
  TenantRecord,
  TenancyStoreError | TenantNotFound | TenantNotResolved,
  TenantStore
> =>
  Option.match(tenantFromSlack(input), {
    onNone: () => Effect.fail(tenantNotResolved("slack", "direct-message")),
    onSome: resolveTenant,
  });

/**
 * A layer that provides the isolated scope for one context.
 *
 * Compose it per interaction. It requires `TenantStore` and provides
 * `TenantScope`, so a command or component handler can read tenant data without
 * receiving a tenant key.
 */
export const TenantLayer = (
  context: TenantContext,
): Layer.Layer<TenantScope, TenancyStoreError | TenantNotFound, TenantStore> =>
  Layer.effect(
    TenantScope,
    Effect.map(resolveTenant(context), (record) =>
      makeTenantScope(record, context.actor ?? record.tenant.key),
    ),
  );

/** Runs an effect with one tenant's scope provided. */
export const withTenant = <A, E, R>(
  context: TenantContext,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  E | TenancyStoreError | TenantNotFound,
  Exclude<R, TenantScope> | TenantStore
> => Effect.provide(effect, TenantLayer(context));

/** The scope for an already-resolved record, without another store read. */
export const scopeOf = (record: TenantRecord, actor?: string): TenantScopeShape =>
  makeTenantScope(record, actor ?? record.tenant.key);
