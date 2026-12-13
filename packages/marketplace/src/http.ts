import { Effect, Match, Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { CompatibilityReason, ManifestIssue } from "./errors";
import {
  DependencyRangeUnsatisfied,
  IncompatibleHost,
  IntegrityMismatch,
  InvalidManifest,
  InvalidRange,
  InvalidRequest,
  InvalidRevenueInput,
  MissingDependency,
  PackageNotFound,
  PublisherMismatch,
  StoreError,
  VersionExists,
  VersionNotFound,
} from "./errors";
import { PackageKind, Permission, type Manifest, type PackageRelease } from "./manifest";
import type { Payout } from "./revenue";
import { Marketplace, type InstallPlan, type SearchQuery, type SearchResult } from "./registry";

/**
 * A transport-normalized request and response pair, plus an adapter to
 * `effect/http`.
 *
 * `handle` is the registry API's whole surface: pure enough to unit test from a
 * plain object, and usable from any server that can produce an
 * `HttpServerRequest`. Routes are versioned under `/v1` only by documentation;
 * this module serves the paths below directly:
 *
 * - `GET  /packages?q=&kind=&publisher=&permission=&maxPrice=&arona=&limit=&offset=`
 * - `GET  /packages/:name`
 * - `GET  /packages/:name/:version`
 * - `GET  /packages/:name/:version/install?arona=&range=&strict=`
 * - `GET  /packages/:name/:version/revenue?units=&processingFeeBps=`
 * - `POST /packages` with `{ manifest, artifactBase64? }`
 *
 * Names are URL-encoded, so `@scope/name` is `%40scope%2Fname` in a path.
 */

export interface RegistryRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string | undefined>>;
  readonly body?: string | undefined;
}

export interface RegistryResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type MarketplaceError =
  | InvalidManifest
  | InvalidRange
  | InvalidRequest
  | PackageNotFound
  | VersionNotFound
  | VersionExists
  | PublisherMismatch
  | IntegrityMismatch
  | MissingDependency
  | DependencyRangeUnsatisfied
  | IncompatibleHost
  | InvalidRevenueInput
  | StoreError;

interface ErrorDetails {
  readonly issues?: ReadonlyArray<ManifestIssue>;
  readonly expected?: string;
  readonly actual?: string;
  readonly reasons?: ReadonlyArray<CompatibilityReason>;
  readonly available?: ReadonlyArray<string>;
}

interface ErrorDocument {
  readonly ok: false;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: ErrorDetails;
  };
}

const json = <A>(status: number, value: A): RegistryResponse => {
  const serialized = JSON.stringify(value);
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: serialized === undefined ? "null" : serialized,
  };
};

const success = <A>(status: number, data: A): RegistryResponse => json(status, { ok: true, data });

const failure = (
  status: number,
  code: string,
  message: string,
  details?: ErrorDetails,
): RegistryResponse => {
  const document: ErrorDocument =
    details === undefined
      ? { ok: false, error: { code, message } }
      : { ok: false, error: { code, message, details } };
  return json(status, document);
};

const errorResponse = (error: MarketplaceError): RegistryResponse =>
  Match.value(error).pipe(
    Match.tag("InvalidManifest", (value) =>
      failure(422, "invalid_manifest", value.message, { issues: value.issues }),
    ),
    Match.tag("InvalidRange", (value) => failure(400, "invalid_range", value.message)),
    Match.tag("InvalidRequest", (value) => failure(400, "invalid_request", value.message)),
    Match.tag("PackageNotFound", (value) => failure(404, "package_not_found", value.message)),
    Match.tag("VersionNotFound", (value) => failure(404, "version_not_found", value.message)),
    Match.tag("VersionExists", (value) => failure(409, "version_exists", value.message)),
    Match.tag("PublisherMismatch", (value) => failure(409, "publisher_mismatch", value.message)),
    Match.tag("IntegrityMismatch", (value) =>
      failure(409, "integrity_mismatch", value.message, {
        expected: value.expected,
        actual: value.actual,
      }),
    ),
    Match.tag("MissingDependency", (value) => failure(422, "missing_dependency", value.message)),
    Match.tag("DependencyRangeUnsatisfied", (value) =>
      failure(409, "dependency_range_unsatisfied", value.message, {
        available: value.available,
      }),
    ),
    Match.tag("IncompatibleHost", (value) =>
      failure(409, "incompatible_host", value.message, { reasons: value.reasons }),
    ),
    Match.tag("InvalidRevenueInput", (value) =>
      failure(400, "invalid_revenue_input", value.message),
    ),
    Match.tag("StoreError", (value) => failure(500, "store_error", value.message)),
    Match.exhaustive,
  );

const decodeSegments = (path: string): Option.Option<ReadonlyArray<string>> => {
  const parts = path.split("/").filter((part) => part !== "");
  const decoded: Array<string> = [];
  for (const part of parts) {
    try {
      decoded.push(decodeURIComponent(part));
    } catch {
      return Option.none();
    }
  }
  return Option.some(decoded);
};

const queryInteger = (query: RegistryRequest["query"], key: string): Option.Option<number> => {
  const raw = query[key];
  if (raw === undefined || raw.trim() === "") return Option.none();
  const value = Number(raw);
  return Number.isSafeInteger(value) ? Option.some(value) : Option.none();
};

const permissionList = (
  raw: string | undefined,
): Effect.Effect<ReadonlyArray<Permission>, InvalidRequest> =>
  Effect.gen(function* () {
    if (raw === undefined) return [];
    const permissions: Array<Permission> = [];
    for (const token of raw.split(",")) {
      const trimmed = token.trim();
      if (trimmed === "") continue;
      const decoded = Schema.decodeUnknownOption(Permission)(trimmed);
      if (Option.isNone(decoded)) {
        return yield* new InvalidRequest({ message: `Unknown permission: ${trimmed}` });
      }
      permissions.push(decoded.value);
    }
    return permissions;
  });

const kindFilter = (
  raw: string | undefined,
): Effect.Effect<PackageKind | undefined, InvalidRequest> =>
  Effect.gen(function* () {
    if (raw === undefined || raw.trim() === "") return undefined;
    const decoded = Schema.decodeUnknownOption(PackageKind)(raw.trim());
    if (Option.isNone(decoded)) {
      return yield* new InvalidRequest({ message: `Unknown package kind: ${raw}` });
    }
    return decoded.value;
  });

const expandSearch = (
  query: RegistryRequest["query"],
): Effect.Effect<SearchQuery, InvalidRequest> =>
  Effect.gen(function* () {
    const permissions = yield* permissionList(query["permission"]);
    const kind = yield* kindFilter(query["kind"]);
    const limit = queryInteger(query, "limit");
    const offset = queryInteger(query, "offset");
    const maxPrice = queryInteger(query, "maxPrice");
    const arona = query["arona"];
    return {
      ...(query["q"] === undefined ? {} : { text: query["q"] }),
      ...(kind === undefined ? {} : { kind }),
      ...(query["publisher"] === undefined ? {} : { publisher: query["publisher"] }),
      ...(permissions.length === 0 ? {} : { permissions }),
      ...(Option.isNone(maxPrice) ? {} : { maxPriceMinor: maxPrice.value }),
      ...(arona === undefined ? {} : { compatibleWith: { arona } }),
      ...(Option.isNone(limit) ? {} : { limit: limit.value }),
      ...(Option.isNone(offset) ? {} : { offset: offset.value }),
    };
  });

const PublishBody = Schema.Struct({
  manifest: Schema.Unknown,
  artifactBase64: Schema.optional(Schema.String),
});

const readPublishBody = (
  body: string,
): Effect.Effect<
  { readonly manifest: unknown; readonly artifact: Uint8Array | undefined },
  InvalidRequest
> =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(PublishBody))(body).pipe(
      Effect.mapError(
        (cause) => new InvalidRequest({ message: `Invalid publish body: ${cause.message}` }),
      ),
    );
    if (decoded.artifactBase64 === undefined) {
      return { manifest: decoded.manifest, artifact: undefined };
    }
    const bytes = Base64.decode(decoded.artifactBase64);
    if (Result.isFailure(bytes)) {
      return yield* new InvalidRequest({ message: "artifactBase64 is not valid base64" });
    }
    return { manifest: decoded.manifest, artifact: bytes.success };
  });

interface RegistryInfo {
  readonly service: "@arona/marketplace";
  readonly api: "v1";
  readonly routes: ReadonlyArray<string>;
}

const registryInfo: RegistryInfo = {
  service: "@arona/marketplace",
  api: "v1",
  routes: [
    "GET /packages",
    "GET /packages/:name",
    "GET /packages/:name/:version",
    "GET /packages/:name/:version/install",
    "GET /packages/:name/:version/revenue",
    "POST /packages",
  ],
};

type SuccessData =
  | RegistryInfo
  | SearchResult
  | ReadonlyArray<Manifest>
  | Manifest
  | InstallPlan
  | Payout
  | PackageRelease;

const route = (
  request: RegistryRequest,
): Effect.Effect<RegistryResponse, MarketplaceError, Marketplace> =>
  Effect.gen(function* () {
    const marketplace = yield* Marketplace;
    const segments = decodeSegments(request.path);
    if (Option.isNone(segments)) {
      return yield* new InvalidRequest({ message: "Malformed path encoding" });
    }
    const parts = segments.value;

    if (parts.length === 0 && request.method === "GET") {
      const data: SuccessData = registryInfo;
      return success(200, data);
    }

    if (request.method === "POST" && parts.length === 1 && parts[0] === "packages") {
      const body = yield* readPublishBody(request.body ?? "");
      const release = yield* marketplace.publish(body);
      const data: SuccessData = release;
      return success(201, data);
    }

    if (request.method === "GET" && parts.length === 1 && parts[0] === "packages") {
      const query = yield* expandSearch(request.query);
      const data: SuccessData = yield* marketplace.search(query);
      return success(200, data);
    }

    const name = parts[1];
    if (request.method === "GET" && parts[0] === "packages" && name !== undefined) {
      if (parts.length === 2) {
        const data: SuccessData = yield* marketplace.versions(name);
        return success(200, data);
      }
      const version = parts[2];
      if (version === undefined) {
        return yield* new InvalidRequest({ message: "Missing package version" });
      }
      if (parts.length === 3) {
        const data: SuccessData = yield* marketplace.find(name, version);
        return success(200, data);
      }
      if (parts.length === 4 && parts[3] === "install") {
        const arona = request.query["arona"];
        if (arona === undefined) {
          return yield* new InvalidRequest({
            message: "The install route needs an `arona` host version",
          });
        }
        const plan = yield* marketplace.plan({
          name,
          // The route names an exact version; a caller that pinned it must not
          // receive a plan for a newer release.
          range: version,
          host: { arona },
          strictCompatibility: request.query["strict"] !== "false",
        });
        const data: SuccessData = plan;
        return success(200, data);
      }
      if (parts.length === 4 && parts[3] === "revenue") {
        const unitsOption = queryInteger(request.query, "units");
        if (request.query["units"] !== undefined && Option.isNone(unitsOption)) {
          return yield* new InvalidRequest({ message: "units must be an integer" });
        }
        const fee = queryInteger(request.query, "processingFeeBps");
        if (request.query["processingFeeBps"] !== undefined && Option.isNone(fee)) {
          return yield* new InvalidRequest({
            message: "processingFeeBps must be an integer",
          });
        }
        const units = Option.getOrElse(unitsOption, () => 1);
        const revenueRequest = Option.isNone(fee)
          ? { units }
          : { units, policy: { processingFeeBps: fee.value } };
        const data: SuccessData = yield* marketplace.revenue(name, version, revenueRequest);
        return success(200, data);
      }
    }

    return failure(404, "not_found", `No route for ${request.method} ${request.path}`);
  });

/** Handles a normalized registry request without failing. */
export const handle = (
  request: RegistryRequest,
): Effect.Effect<RegistryResponse, never, Marketplace> =>
  route(request).pipe(Effect.catch((error) => Effect.succeed(errorResponse(error))));

/** `effect/http` adapter: reads the active request and writes a JSON response. */
export const httpHandler: Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest | Marketplace
> = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = new URL(request.url, "http://registry.invalid");
  const query: Record<string, string | undefined> = {};
  for (const [key, value] of url.searchParams) {
    if (query[key] === undefined) query[key] = value;
  }
  const body =
    request.method === "POST"
      ? yield* request.text.pipe(Effect.orElseSucceed(() => ""))
      : undefined;
  const response = yield* handle({ method: request.method, path: url.pathname, query, body });
  return HttpServerResponse.text(response.body, {
    contentType: "application/json; charset=utf-8",
  }).pipe(HttpServerResponse.setStatus(response.status));
});
