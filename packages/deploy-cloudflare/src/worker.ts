import * as Cloudflare from "@alchemy.run/cloudflare";
import type { D1DatabaseLike, KVNamespaceLike } from "@arona/store-cloudflare";
import { Effect, Layer, Predicate, Schema } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * The resources and values a deployed Arona Worker reads at request time.
 *
 * The package stays chat-agnostic: it binds Cloudflare resources and hands
 * them to the application layer. Discord, Slack, or a future adapter supplies
 * the client and the request handler.
 */
export interface CloudflareRuntime {
  readonly DB?: D1DatabaseLike | undefined;
  readonly KV?: KVNamespaceLike | undefined;
  /** Raw Worker environment values, including secrets and build metadata. */
  readonly env: Readonly<Record<string, unknown>>;
}

/** Reads a required string from the Worker environment. */
export const requireString = (runtime: CloudflareRuntime, name: string): string => {
  const value = runtime.env[name];
  if (typeof value === "string" && value !== "") return value;
  throw new Error(`The Worker is missing ${name}`);
};

/** Reads an optional string from the Worker environment. */
export const optionalString = (runtime: CloudflareRuntime, name: string): string | undefined => {
  const value = runtime.env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** Reads the required D1 binding. */
export const requireDatabase = (runtime: CloudflareRuntime): D1DatabaseLike => {
  if (runtime.DB === undefined) throw new Error("The Worker is missing its D1 DB binding");
  return runtime.DB;
};

/**
 * Decodes the raw Worker environment with a `Schema`.
 *
 * One schema then describes both the deploy-time `env` object and the
 * request-time values, so a missing or mistyped secret fails with a typed
 * error before the handler runs.
 */
export const decodeEnv = <A>(
  schema: Schema.Codec<A, unknown, never>,
  runtime: CloudflareRuntime,
): Effect.Effect<A, Schema.SchemaError> => Schema.decodeEffect(schema)(runtime.env);

/** One compatibility setting for the Worker runtime. */
export interface CloudflareCompatibility {
  readonly flags?: ReadonlyArray<string> | undefined;
  readonly date?: string | undefined;
}

/** Options for deploying an Arona app as a Cloudflare Worker. */
export interface CloudflareWorkerOptions<R> {
  /** Usually `import.meta.url` from the file exporting this Worker. */
  readonly main: string;
  /** The D1 database bound as `DB` and passed to `layer` and `fetch`. */
  readonly database?:
    | Cloudflare.D1.Database
    | Effect.Effect<Cloudflare.D1.Database, never, unknown>
    | undefined;
  /** The KV namespace bound as `KV` and passed to `layer` and `fetch`. */
  readonly cache?:
    | Cloudflare.KV.Namespace
    | Effect.Effect<Cloudflare.KV.Namespace, never, unknown>
    | undefined;
  /** Deploy-time environment values, including secrets. */
  readonly env: Cloudflare.WorkerEnv;
  /**
   * Builds the application layer from the bound resources and environment.
   * It provides the services `fetch` uses.
   */
  readonly layer: (runtime: CloudflareRuntime) => Layer.Layer<R, never, never>;
  /**
   * Handles one inbound web request with the services from `layer`.
   *
   * Return a response rather than failing; a defect becomes a 500 so a bad
   * request cannot take the Worker down.
   */
  readonly fetch: (
    request: Request,
    runtime: CloudflareRuntime,
  ) => Effect.Effect<Response, never, R>;
  readonly compatibility?: CloudflareCompatibility | undefined;
}

const isD1DatabaseLike = (value: unknown): value is D1DatabaseLike =>
  Predicate.isObject(value) && typeof value["prepare"] === "function";

const kvMethods = ["get", "put", "delete", "list"] as const;

const isKVNamespaceLike = (value: unknown): value is KVNamespaceLike =>
  Predicate.isObject(value) && kvMethods.every((method) => typeof value[method] === "function");

const runtimeBindings = (env: Record<string, unknown>): CloudflareRuntime => {
  const db = env["DB"];
  const kv = env["KV"];
  if (db !== undefined && !isD1DatabaseLike(db)) {
    throw new Error("The Worker has an invalid D1 DB binding");
  }
  if (kv !== undefined && !isKVNamespaceLike(kv)) {
    throw new Error("The Worker has an invalid KV binding");
  }
  return {
    ...(db === undefined ? {} : { DB: db }),
    ...(kv === undefined ? {} : { KV: kv }),
    env,
  };
};

interface WebRequestSource {
  readonly source?: Request | undefined;
}

const isWebRequestSource = (value: unknown): value is WebRequestSource =>
  Predicate.isObject(value) &&
  (value["source"] === undefined || value["source"] instanceof Request);

const compatibilityJson = (compatibility: CloudflareCompatibility | undefined) => {
  if (compatibility === undefined) return {};
  return {
    compatibility: {
      ...(compatibility.date === undefined ? {} : { date: compatibility.date }),
      ...(compatibility.flags === undefined ? {} : { flags: [...compatibility.flags] }),
    },
  };
};

const workerEnv = <R>(options: CloudflareWorkerOptions<R>) => ({
  ...(options.database === undefined ? {} : { DB: options.database }),
  ...(options.cache === undefined ? {} : { KV: options.cache }),
  ...options.env,
});

const workerModule = <R>(runtime: CloudflareRuntime, options: CloudflareWorkerOptions<R>) => {
  const app = options.layer(runtime);
  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!isWebRequestSource(request) || request.source === undefined) {
        return HttpServerResponse.fromWeb(
          new Response("The Worker request has no Web source", { status: 500 }),
        );
      }
      const response = yield* options
        .fetch(request.source, runtime)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Worker fetch failed", cause).pipe(
              Effect.as(new Response("The Worker request failed", { status: 500 })),
            ),
          ),
        );
      return HttpServerResponse.fromWeb(response);
    }).pipe(Effect.provide(app), Effect.scoped),
  };
};

/**
 * Deploys an Arona app as a Cloudflare Worker.
 *
 * Bind D1/KV in the Alchemy config. The app layer builds the chat adapter's
 * client from the runtime bindings, and `fetch` maps one web request onto that
 * client's handler. The same Worker recipe serves Discord's HTTP interactions
 * endpoint and Slack's Events API endpoint.
 */
export const Worker = <R>(
  id: string,
  options: CloudflareWorkerOptions<R>,
): Effect.Effect<Cloudflare.Worker, never, Cloudflare.Providers> =>
  Cloudflare.Worker(
    id,
    {
      main: options.main,
      env: workerEnv(options),
      ...compatibilityJson(options.compatibility),
    },
    Effect.gen(function* () {
      const runtime = runtimeBindings(yield* Cloudflare.WorkerEnvironment);
      return workerModule(runtime, options);
    }),
  );
