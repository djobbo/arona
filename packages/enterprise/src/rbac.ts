import { Context, Data, Effect, HashMap, Layer, Option, Ref, Schema } from "effect";

/**
 * Role-based access control.
 *
 * Evaluation is deny-by-default: a request is allowed only when a grant
 * matches and no explicit deny matches. Explicit denies always win. Unknown
 * principals, disabled principals and principals that reference an unknown
 * role fail closed.
 */

/** A permission is a non-empty identifier such as `audit:read`. */
export const PermissionId = Schema.NonEmptyString;

/** A resource scope is a non-empty `/`-separated hierarchy such as `tenant/acme`. */
export const ScopeId = Schema.NonEmptyString;

/** A permission granted on either a global or a scoped resource. */
export class Grant extends Schema.Class<Grant, { readonly brand: unique symbol }>("Grant")({
  /**
   * Permission name. `*` matches every permission and a trailing `:*`
   * matches every permission with that prefix.
   */
  permission: PermissionId,
  /**
   * Resource scope. Omitted means global. `*` matches one path segment and
   * `**` matches the remaining segments.
   */
  scope: Schema.optionalKey(ScopeId),
}) {}

/** A named bundle of grants and explicit denies. */
export class Role extends Schema.Class<Role, { readonly brand: unique symbol }>("Role")({
  id: Schema.NonEmptyString,
  grants: Schema.Array(Grant),
  denies: Schema.Array(Grant),
}) {}

/** A human, service or group that can be authorized. */
export class Principal extends Schema.Class<Principal, { readonly brand: unique symbol }>(
  "Principal",
)({
  id: Schema.NonEmptyString,
  roles: Schema.Array(Schema.NonEmptyString),
  grants: Schema.Array(Grant),
  denies: Schema.Array(Grant),
  enabled: Schema.optionalKey(Schema.Boolean),
}) {}

/** The serialisable policy an administrator edits. */
export class PolicyDocument extends Schema.Class<PolicyDocument, { readonly brand: unique symbol }>(
  "PolicyDocument",
)({
  roles: Schema.Array(Role),
  principals: Schema.Array(Principal),
}) {}

/** A request to perform one permission on an optional resource scope. */
export const AccessRequest = Schema.Struct({
  permission: PermissionId,
  scope: Schema.optionalKey(ScopeId),
});
export type AccessRequest = typeof AccessRequest.Type;

/** A compiled, lookup-oriented view of a policy document. */
export interface CompiledPolicy {
  readonly roles: HashMap.HashMap<string, Role>;
  readonly principals: HashMap.HashMap<string, Principal>;
}

/** Stable machine-readable denial codes for logs and API responses. */
export const DenialCode = {
  unknownPrincipal: "rbac.unknown_principal",
  disabledPrincipal: "rbac.disabled_principal",
  unknownRole: "rbac.unknown_role",
  noMatchingGrant: "rbac.no_matching_grant",
  explicitlyDenied: "rbac.explicitly_denied",
} as const;

/** Why a request was denied. */
export type Denial = Data.TaggedEnum<{
  UnknownPrincipal: {};
  DisabledPrincipal: {};
  UnknownRole: { readonly role: string };
  NoMatchingGrant: {};
  ExplicitlyDenied: {
    readonly permission: string;
    readonly scope: string | undefined;
    readonly source: "direct" | "role";
    readonly role: string | undefined;
  };
}>;

export const Denial = Data.taggedEnum<Denial>();

/** The grant that satisfied a request. */
export interface AccessGrant {
  readonly permission: string;
  readonly scope: Option.Option<string>;
  readonly source: "direct" | "role";
  readonly role: Option.Option<string>;
}

/** The outcome of authorization. */
export type Decision = Data.TaggedEnum<{
  Allowed: { readonly access: AccessGrant };
  Denied: { readonly denial: Denial };
}>;

export const Decision = Data.taggedEnum<Decision>();

/** A policy document that cannot be compiled safely. */
export class PolicyConfigError extends Schema.TaggedError<
  PolicyConfigError,
  { readonly brand: unique symbol }
>()("PolicyConfigError", {
  message: Schema.String,
  id: Schema.String,
  code: Schema.Literals(["duplicate_role", "duplicate_principal"]),
}) {}

/** A typed failure returned by {@link RbacShape.require}. */
export class AccessDenied extends Schema.TaggedError<
  AccessDenied,
  { readonly brand: unique symbol }
>()("AccessDenied", {
  message: Schema.String,
  principalId: Schema.String,
  permission: Schema.String,
  scope: Schema.optionalKey(Schema.String),
  /** One of {@link DenialCode}. */
  reason: Schema.String,
}) {}

const permissionMatches = (pattern: string, permission: string): boolean => {
  if (pattern === "*") return true;
  if (pattern.endsWith(":*")) return permission.startsWith(pattern.slice(0, -1));
  return pattern === permission;
};

const segments = (value: string): ReadonlyArray<string> =>
  value.split("/").filter((segment) => segment.length > 0);

const scopeMatches = (pattern: string, scope: string): boolean => {
  const patternSegments = segments(pattern);
  const scopeSegments = segments(scope);

  const match = (patternIndex: number, scopeIndex: number): boolean => {
    const segment = patternSegments[patternIndex];
    if (segment === undefined) return scopeIndex === scopeSegments.length;
    if (segment === "**") {
      return (
        match(patternIndex + 1, scopeIndex) ||
        (scopeIndex < scopeSegments.length && match(patternIndex, scopeIndex + 1))
      );
    }
    if (scopeIndex >= scopeSegments.length) return false;
    const candidate = scopeSegments[scopeIndex];
    if (candidate === undefined) return false;
    return (segment === "*" || segment === candidate) && match(patternIndex + 1, scopeIndex + 1);
  };

  return match(0, 0);
};

const grantMatches = (grant: Grant, request: AccessRequest): boolean => {
  if (!permissionMatches(grant.permission, request.permission)) return false;
  if (grant.scope === undefined) return true;
  if (request.scope === undefined) return false;
  return scopeMatches(grant.scope, request.scope);
};

const explicitDeny = (
  grants: ReadonlyArray<Grant>,
  request: AccessRequest,
  source: "direct" | "role",
  role: string | undefined,
): Denial | undefined => {
  const grant = grants.find((candidate) => grantMatches(candidate, request));
  if (grant === undefined) return undefined;
  return Denial.ExplicitlyDenied({
    permission: grant.permission,
    scope: request.scope,
    source,
    role,
  });
};

/**
 * Compiles a policy document once so authorization does not rebuild maps on
 * every request. Duplicate ids are rejected because the last writer would
 * otherwise silently win.
 */
export const compilePolicy = (
  document: PolicyDocument,
): Effect.Effect<CompiledPolicy, PolicyConfigError> =>
  Effect.gen(function* () {
    let roles = HashMap.empty<string, Role>();
    for (const role of document.roles) {
      if (HashMap.has(roles, role.id)) {
        return yield* new PolicyConfigError({
          message: `Duplicate role id: ${role.id}`,
          id: role.id,
          code: "duplicate_role",
        });
      }
      roles = HashMap.set(roles, role.id, role);
    }

    let principals = HashMap.empty<string, Principal>();
    for (const principal of document.principals) {
      if (HashMap.has(principals, principal.id)) {
        return yield* new PolicyConfigError({
          message: `Duplicate principal id: ${principal.id}`,
          id: principal.id,
          code: "duplicate_principal",
        });
      }
      principals = HashMap.set(principals, principal.id, principal);
    }

    return { roles, principals };
  });

/**
 * Evaluates one request against a compiled policy.
 *
 * Explicit denies are checked before grants, and a principal that references
 * an unknown role is denied rather than partially evaluated.
 */
export const evaluate = (
  policy: CompiledPolicy,
  principalId: string,
  request: AccessRequest,
): Decision => {
  const principal = Option.getOrUndefined(HashMap.get(policy.principals, principalId));
  if (principal === undefined) return Decision.Denied({ denial: Denial.UnknownPrincipal() });
  if (principal.enabled === false) {
    return Decision.Denied({ denial: Denial.DisabledPrincipal() });
  }

  const roles: Array<Role> = [];
  for (const roleId of principal.roles) {
    const role = Option.getOrUndefined(HashMap.get(policy.roles, roleId));
    if (role === undefined) {
      return Decision.Denied({ denial: Denial.UnknownRole({ role: roleId }) });
    }
    roles.push(role);
  }

  const directDenial = explicitDeny(principal.denies, request, "direct", undefined);
  if (directDenial !== undefined) return Decision.Denied({ denial: directDenial });

  for (const role of roles) {
    const roleDenial = explicitDeny(role.denies, request, "role", role.id);
    if (roleDenial !== undefined) return Decision.Denied({ denial: roleDenial });
  }

  const directGrant = principal.grants.find((grant) => grantMatches(grant, request));
  if (directGrant !== undefined) {
    return Decision.Allowed({
      access: {
        permission: directGrant.permission,
        scope: Option.fromUndefinedOr(directGrant.scope),
        source: "direct",
        role: Option.none(),
      },
    });
  }

  for (const role of roles) {
    const grant = role.grants.find((candidate) => grantMatches(candidate, request));
    if (grant !== undefined) {
      return Decision.Allowed({
        access: {
          permission: grant.permission,
          scope: Option.fromUndefinedOr(grant.scope),
          source: "role",
          role: Option.some(role.id),
        },
      });
    }
  }

  return Decision.Denied({ denial: Denial.NoMatchingGrant() });
};

/** A stable code for a denial, without a policy- or user-specific message. */
export const denialCode = (denial: Denial): string =>
  Denial.$match(denial, {
    UnknownPrincipal: () => DenialCode.unknownPrincipal,
    DisabledPrincipal: () => DenialCode.disabledPrincipal,
    UnknownRole: () => DenialCode.unknownRole,
    NoMatchingGrant: () => DenialCode.noMatchingGrant,
    ExplicitlyDenied: () => DenialCode.explicitlyDenied,
  });

const denied = (principalId: string, request: AccessRequest, denial: Denial): AccessDenied =>
  new AccessDenied({
    message: "Access denied.",
    principalId,
    permission: request.permission,
    ...(request.scope === undefined ? {} : { scope: request.scope }),
    reason: denialCode(denial),
  });

export interface RbacShape {
  /** The live policy document. */
  readonly policy: Effect.Effect<PolicyDocument>;
  /** Evaluates a request without failing. The decision carries the reason. */
  readonly authorize: (principalId: string, request: AccessRequest) => Effect.Effect<Decision>;
  /** Evaluates a request, failing with {@link AccessDenied} when denied. */
  readonly require: (
    principalId: string,
    request: AccessRequest,
  ) => Effect.Effect<AccessGrant, AccessDenied>;
  /** Replaces the policy after a successful compile. */
  readonly replace: (document: PolicyDocument) => Effect.Effect<void, PolicyConfigError>;
}

interface RbacState {
  readonly document: PolicyDocument;
  readonly compiled: CompiledPolicy;
}

/** A deep copy for policy values, which are plain JSON documents. */
const clonePolicy = (document: PolicyDocument): PolicyDocument =>
  JSON.parse(JSON.stringify(document)) as PolicyDocument;

/** The RBAC service, holding one compiled policy in a `Ref`. */
export class Rbac extends Context.Service<Rbac, RbacShape>()("@arona/enterprise/Rbac") {
  /** Builds the service, failing when the policy document is invalid. */
  static readonly layer = (document: PolicyDocument): Layer.Layer<Rbac, PolicyConfigError> =>
    Layer.effect(
      Rbac,
      Effect.gen(function* () {
        // Own a deep copy: neither the caller's document nor a returned
        // `policy` value can mutate the compiled authorization state.
        const owned = clonePolicy(document);
        const compiled = yield* compilePolicy(owned);
        const state = yield* Ref.make<RbacState>({ document: owned, compiled });

        const authorize = (principalId: string, request: AccessRequest): Effect.Effect<Decision> =>
          Effect.map(Ref.get(state), (current) => evaluate(current.compiled, principalId, request));

        const require = (
          principalId: string,
          request: AccessRequest,
        ): Effect.Effect<AccessGrant, AccessDenied> =>
          Effect.gen(function* () {
            const decision = yield* authorize(principalId, request);
            return yield* Decision.$match(decision, {
              Allowed: ({ access }) => Effect.succeed(access),
              Denied: ({ denial }) => Effect.fail(denied(principalId, request, denial)),
            });
          });

        return Rbac.of({
          policy: Effect.map(Ref.get(state), (current) => clonePolicy(current.document)),
          authorize,
          require,
          replace: (next) =>
            Effect.gen(function* () {
              const ownedNext = clonePolicy(next);
              const nextCompiled = yield* compilePolicy(ownedNext);
              yield* Ref.set(state, { document: ownedNext, compiled: nextCompiled });
            }),
        });
      }),
    );
}
