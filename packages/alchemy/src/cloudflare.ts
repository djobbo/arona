import * as Cloudflare from "@alchemy.run/cloudflare";
import { d1SessionStore, type D1DatabaseLike, type KVNamespaceLike } from "@arona/cloudflare";
import {
  createInteractionsHandler,
  DiscordWorkerClient,
  DiscordRest,
  type WorkerCommand,
} from "@arona/discord/worker";
import { Effect, Layer, Redacted } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** The env values the Worker reads at runtime. */
export interface DiscordCloudflareRuntimeEnv {
  readonly DB: D1DatabaseLike;
  readonly KV?: KVNamespaceLike | undefined;
  readonly DISCORD_APP_TOKEN: string;
  readonly DISCORD_PUBLIC_KEY: string;
  readonly BUILD_ID?: string | undefined;
}

/** The values Alchemy puts into the Worker's env at deploy time. */
export interface DiscordCloudflareBindings {
  readonly DISCORD_APP_TOKEN: string | Redacted.Redacted<string>;
  readonly DISCORD_PUBLIC_KEY: string;
  readonly BUILD_ID?: string | undefined;
}

export interface DiscordCloudflareClientContext {
  readonly db: D1DatabaseLike;
  readonly kv?: KVNamespaceLike | undefined;
  readonly env: DiscordCloudflareRuntimeEnv;
}

export interface DiscordCloudflareWorkerOptions {
  /** Usually `import.meta.url` from the file exporting this Worker. */
  readonly main: string;
  readonly database: Cloudflare.D1.Database | Effect.Effect<Cloudflare.D1.Database, never, any>;
  readonly cache?:
    | Cloudflare.KV.Namespace
    | Effect.Effect<Cloudflare.KV.Namespace, never, any>
    | undefined;
  /** Defaults to a D1-backed `DiscordWorkerClient` with these commands. */
  readonly commands?: ReadonlyArray<WorkerCommand>;
  /** Override how the client is built from the bound D1/KV resources. */
  readonly client?: (
    context: DiscordCloudflareClientContext,
  ) => import("@arona/discord/worker").DiscordClientShape;
  readonly env: DiscordCloudflareBindings;
  readonly compatibility?:
    | {
        readonly flags?: ReadonlyArray<string> | undefined;
        readonly date?: string | undefined;
      }
    | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isD1DatabaseLike = (value: unknown): value is D1DatabaseLike =>
  isRecord(value) && typeof value["prepare"] === "function";

const kvMethods = ["get", "put", "delete", "list"] as const;

const isKVNamespaceLike = (value: unknown): value is KVNamespaceLike =>
  isRecord(value) && kvMethods.every((method) => typeof value[method] === "function");

const requiredString = (env: Record<string, unknown>, key: string): string => {
  const value = env[key];
  if (typeof value === "string" && value !== "") return value;
  throw new Error(`The Worker is missing ${key}`);
};

const optionalKV = (env: Record<string, unknown>): { readonly KV?: KVNamespaceLike } => {
  const value = env["KV"];
  if (value === undefined) return {};
  if (isKVNamespaceLike(value)) return { KV: value };
  throw new Error("The Worker has an invalid KV binding");
};

const optionalBuildId = (env: Record<string, unknown>): { readonly BUILD_ID?: string } => {
  const value = env["BUILD_ID"];
  return typeof value === "string" ? { BUILD_ID: value } : {};
};

const requireEnv = (env: Record<string, unknown>): DiscordCloudflareRuntimeEnv => {
  const db = env["DB"];
  if (!isD1DatabaseLike(db)) throw new Error("The Worker is missing its D1 DB binding");
  return {
    DB: db,
    ...optionalKV(env),
    DISCORD_APP_TOKEN: requiredString(env, "DISCORD_APP_TOKEN"),
    DISCORD_PUBLIC_KEY: requiredString(env, "DISCORD_PUBLIC_KEY"),
    ...optionalBuildId(env),
  };
};

/**
 * An Effectful Cloudflare Worker for a Discord HTTP endpoint.
 *
 * Bind D1/KV in the Alchemy config; the Discord client is constructed once at
 * Worker start, using the bound D1 store. Commands are passed in the same
 * config, so the caller never writes a raw Worker module.
 *
 * The Worker uses inline acknowledgements. For slow work, build a custom
 * `client` and use a separate raw Worker with `defer`/`waitUntil`.
 */
const compatibilityJson = (compatibility: DiscordCloudflareWorkerOptions["compatibility"]) => {
  if (compatibility === undefined) return {};
  return {
    compatibility: {
      ...(compatibility.date === undefined ? {} : { date: compatibility.date }),
      ...(compatibility.flags === undefined ? {} : { flags: [...compatibility.flags] }),
    },
  };
};

const workerEnv = (options: DiscordCloudflareWorkerOptions) => ({
  DB: options.database,
  ...(options.cache === undefined ? {} : { KV: options.cache }),
  ...options.env,
});

const clientLayer = (
  options: DiscordCloudflareWorkerOptions,
  runtime: DiscordCloudflareRuntimeEnv,
) =>
  options.client === undefined
    ? DiscordWorkerClient.layer({
        sessions: d1SessionStore(runtime.DB),
        ...(runtime.BUILD_ID === undefined ? {} : { build: runtime.BUILD_ID }),
        commands: options.commands ?? [],
      })
    : Layer.succeed(
        DiscordWorkerClient,
        options.client({ db: runtime.DB, kv: runtime.KV, env: runtime }),
      );

const fetchHandler = (
  handler: ReturnType<typeof createInteractionsHandler>,
  rest: import("@arona/discord/worker").DiscordRestShape,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const source = (request as { source?: Request }).source;
    if (source === undefined) {
      return HttpServerResponse.fromWeb(
        new Response("The Worker request has no Web source", { status: 500 }),
      );
    }
    const response = yield* handler(source).pipe(Effect.provideService(DiscordRest, rest));
    return HttpServerResponse.fromWeb(response);
  });

const workerModule = (
  runtime: DiscordCloudflareRuntimeEnv,
  workerLayer: Layer.Layer<any, any, any>,
) =>
  Effect.gen(function* () {
    const rest = yield* DiscordRest;
    const client = yield* DiscordWorkerClient;
    const handler = createInteractionsHandler({
      client,
      publicKey: runtime.DISCORD_PUBLIC_KEY,
    });
    return { fetch: fetchHandler(handler, rest) };
  }).pipe(Effect.provide(workerLayer));

const tokenOf = (token: DiscordCloudflareBindings["DISCORD_APP_TOKEN"]): string =>
  typeof token === "string" ? token : Redacted.value(token);

export const Worker = (id: string, options: DiscordCloudflareWorkerOptions) =>
  Cloudflare.Worker(
    id,
    {
      main: options.main,
      env: workerEnv(options),
      ...compatibilityJson(options.compatibility),
    },
    Effect.gen(function* () {
      const runtime = requireEnv(yield* Cloudflare.WorkerEnvironment);
      return yield* workerModule(runtime, clientLayer(options, runtime));
    }).pipe(Effect.provide(DiscordRest.layer({ token: tokenOf(options.env.DISCORD_APP_TOKEN) }))),
  );
