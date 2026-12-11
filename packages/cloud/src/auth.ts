import {
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { HttpClientRequest } from "effect/http";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";
import { ProjectId, type ProjectId as ProjectIdType } from "./domain";
import { Unauthorized, unauthorized } from "./errors";

/** The caller identity attached to an authenticated request. */
export const Principal = Schema.Struct({
  keyId: Schema.NonEmptyString,
  projectId: ProjectId,
  label: Schema.optional(Schema.String),
});
export type Principal = typeof Principal.Type;

/** The principal for the current request, provided by {@link BearerAuth}. */
export class CurrentPrincipal extends Context.Service<
  CurrentPrincipal,
  Principal
>()("arona/cloud/CurrentPrincipal") {}

/**
 * A pluggable bearer-token verifier.
 *
 * The cloud package deliberately has no auth-provider dependency. A host binds
 * this service to its own key table, JWT issuer, or session store. The package
 * ships {@link layerFake} for tests and local development.
 */
export class ApiKeyVerifier extends Context.Service<
  ApiKeyVerifier,
  {
    readonly verify: (
      credential: Redacted.Redacted<string>,
    ) => Effect.Effect<Principal, Unauthorized>;
  }
>()("arona/cloud/ApiKeyVerifier") {}

export interface FakeApiKey {
  /** The raw bearer token accepted by the fake verifier. */
  readonly token: string;
  readonly principal: Principal;
}

/** A deterministic verifier for tests and local demos. */
export const layerFake = (
  keys: ReadonlyArray<FakeApiKey>,
): Layer.Layer<ApiKeyVerifier> => {
  const keysByToken = HashMap.fromIterable(
    keys.map((key) => [key.token, key.principal] as const),
  );
  return Layer.succeed(
    ApiKeyVerifier,
    ApiKeyVerifier.of({
      verify: (credential) => {
        const principal = HashMap.get(keysByToken, Redacted.value(credential));
        if (Option.isNone(principal)) {
          return Effect.fail(unauthorized("Unknown API key"));
        }
        return Effect.succeed(principal.value);
      },
    }),
  );
};

/** A convenience fake key bound to one project. */
export const fakeKey = (
  projectId: ProjectIdType,
  token = "arona_test_key",
  keyId = "key_test",
): FakeApiKey => ({
  token,
  principal: { keyId, projectId, label: "Test key" },
});

export class BearerAuth extends HttpApiMiddleware.Service<
  BearerAuth,
  { provides: CurrentPrincipal }
>()("arona/cloud/BearerAuth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
  error: Unauthorized,
}) {}

/** Server middleware that resolves a bearer token into a `CurrentPrincipal`. */
export const layer = Layer.effect(
  BearerAuth,
  Effect.gen(function* () {
    const verifier = yield* ApiKeyVerifier;
    return BearerAuth.of({
      bearer: Effect.fnUntraced(function* (httpEffect, { credential }) {
        const principal = yield* verifier.verify(credential);
        return yield* Effect.provideService(
          httpEffect,
          CurrentPrincipal,
          principal,
        );
      }),
    });
  }),
);

/** Client middleware that attaches a bearer token to generated API clients. */
export const clientLayer = (token: string) =>
  HttpApiMiddleware.layerClient(BearerAuth, ({ next, request }) =>
    next(HttpClientRequest.bearerToken(request, token)),
  );
