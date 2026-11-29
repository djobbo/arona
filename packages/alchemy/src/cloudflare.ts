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

const isKVNamespaceLike = (value: unknown): value is KVNamespaceLike =>
  isRecord(value) &&
  typeof value["get"] === "function" &&
  typeof value["put"] === "function" &&
  typeof value["delete"] === "function" &&
  typeof value["list"] === "function";

const requireEnv = (env: Record<string, unknown>): DiscordCloudflareRuntimeEnv => {
  const db = env["DB"];
  const token = env["DISCORD_APP_TOKEN"];
  const publicKey = env["DISCORD_PUBLIC_KEY"];
  if (!isD1DatabaseLike(db)) throw new Error("The Worker is missing its D1 DB binding");
  if (typeof token !== "string" || token === "") {
    throw new Error("The Worker is missing DISCORD_APP_TOKEN");
  }
  if (typeof publicKey !== "string" || publicKey === "") {
    throw new Error("The Worker is missing DISCORD_PUBLIC_KEY");
  }
  return {
    DB: db,
    ...(env["KV"] === undefined
      ? {}
      : isKVNamespaceLike(env["KV"])
        ? { KV: env["KV"] }
        : (() => {
            throw new Error("The Worker has an invalid KV binding");
          })()),
    DISCORD_APP_TOKEN: token,
    DISCORD_PUBLIC_KEY: publicKey,
    ...(typeof env["BUILD_ID"] === "string" ? { BUILD_ID: env["BUILD_ID"] } : {}),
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
export const Worker = (id: string, options: DiscordCloudflareWorkerOptions) =>
  Cloudflare.Worker(
    id,
    {
      main: options.main,
      env: {
        DB: options.database,
        ...(options.cache === undefined ? {} : { KV: options.cache }),
        ...options.env,
      },
      ...(options.compatibility === undefined
        ? {}
        : {
            compatibility: {
              ...(options.compatibility.date === undefined
                ? {}
                : { date: options.compatibility.date }),
              ...(options.compatibility.flags === undefined
                ? {}
                : { flags: [...options.compatibility.flags] }),
            },
          }),
    },
    Effect.gen(function* () {
      const runtime = requireEnv(yield* Cloudflare.WorkerEnvironment);
      const workerLayer =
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

      return yield* Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const client = yield* DiscordWorkerClient;
        const handler = createInteractionsHandler({
          client,
          publicKey: runtime.DISCORD_PUBLIC_KEY,
        });

        return {
          fetch: Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const source = (request as { source?: Request }).source;
            if (source === undefined) {
              return HttpServerResponse.fromWeb(
                new Response("The Worker request has no Web source", { status: 500 }),
              );
            }
            const response = yield* handler(source).pipe(
              Effect.provideService(DiscordRest, rest),
            );
            return HttpServerResponse.fromWeb(response);
          }),
        };
      }).pipe(Effect.provide(workerLayer));
    }).pipe(
      Effect.provide(
        DiscordRest.layer({
          token:
            typeof options.env.DISCORD_APP_TOKEN === "string"
              ? options.env.DISCORD_APP_TOKEN
              : Redacted.value(options.env.DISCORD_APP_TOKEN),
        }),
      ),
    ),
  );
