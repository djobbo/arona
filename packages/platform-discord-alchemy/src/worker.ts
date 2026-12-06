import * as Cloudflare from "@alchemy.run/cloudflare";
import { Reliability } from "@arona/core";
import { D1, type D1DatabaseLike, type KVNamespaceLike } from "@arona/store-cloudflare";
import {
  createInteractionsHandler,
  DiscordWorkerClient,
  DiscordRest,
  type StoredResponse,
  type WorkerCommand,
} from "@arona/platform-discord/worker";
import { Context, Duration, Effect, Layer, Option, Predicate, Redacted } from "effect";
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
  readonly DISCORD_APP_TOKEN: Redacted.Redacted<string>;
  readonly DISCORD_PUBLIC_KEY: string;
  readonly BUILD_ID?: string | undefined;
}

/** The bound Cloudflare resources available to a custom client layer. */
export interface CloudflareBindingValues {
  readonly DB: D1DatabaseLike;
  readonly KV?: KVNamespaceLike | undefined;
  readonly DISCORD_APP_TOKEN: Redacted.Redacted<string>;
  readonly DISCORD_PUBLIC_KEY: string;
  readonly BUILD_ID?: string | undefined;
}

export class CloudflareBindings extends Context.Service<
  CloudflareBindings,
  CloudflareBindingValues
>()("@arona/platform-discord-alchemy/worker/CloudflareBindings") {}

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
  readonly clientLayer?:
    | Layer.Layer<
        import("@arona/platform-discord/worker").DiscordWorkerClient,
        never,
        CloudflareBindings
      >
    | undefined;
  readonly env: DiscordCloudflareBindings;
  readonly compatibility?:
    | {
        readonly flags?: ReadonlyArray<string> | undefined;
        readonly date?: string | undefined;
      }
    | undefined;
}

const isD1DatabaseLike = (value: unknown): value is D1DatabaseLike =>
  Predicate.isObject(value) && typeof value["prepare"] === "function";

const kvMethods = ["get", "put", "delete", "list"] as const;

const isKVNamespaceLike = (value: unknown): value is KVNamespaceLike =>
  Predicate.isObject(value) && kvMethods.every((method) => typeof value[method] === "function");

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
) => {
  const bindings = Layer.succeed(CloudflareBindings, {
    ...runtime,
    DISCORD_APP_TOKEN: Redacted.make(runtime.DISCORD_APP_TOKEN),
  });
  if (options.clientLayer !== undefined) {
    return options.clientLayer.pipe(Layer.provide(bindings), Layer.orDie);
  }
  return DiscordWorkerClient.layer({
    build: Option.fromNullishOr(runtime.BUILD_ID),
    commands: options.commands ?? [],
  }).pipe(Layer.provide(D1.layer(runtime.DB, { migrate: false })), Layer.orDie);
};

const fetchHandler = (
  handler: ReturnType<typeof createInteractionsHandler>,
  rest: import("@arona/platform-discord/worker").DiscordRestShape,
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
  workerLayer: Layer.Layer<any, never, never>,
) =>
  Effect.gen(function* () {
    // Construction runs once per isolate, so the gate's admission count and the
    // dedupe cache survive across requests; the layer-backed client and REST
    // services are rebuilt per request by `fetch`.
    const gate = yield* Reliability.makeGate({ concurrency: 1, capacity: 64 });
    const dedupe = yield* Reliability.makeSingleFlight<string, StoredResponse, never>({
      capacity: 1_000,
      timeToLive: Duration.minutes(15),
    });
    const drain = yield* Reliability.makeDrain({ timeout: Duration.seconds(10) });

    return {
      fetch: Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const client = yield* DiscordWorkerClient;
        const handler = createInteractionsHandler({
          client,
          publicKey: runtime.DISCORD_PUBLIC_KEY,
          gate,
          dedupe,
          drain,
        });
        return yield* fetchHandler(handler, rest);
      }).pipe(Effect.provide(workerLayer), Effect.scoped),
    };
  });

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
      return yield* workerModule(
        runtime,
        Layer.merge(
          clientLayer(options, runtime),
          DiscordRest.layerFetch({ token: options.env.DISCORD_APP_TOKEN }),
        ),
      );
    }),
  );
