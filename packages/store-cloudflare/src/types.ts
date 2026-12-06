// traits-ignore-file effect-native-apis-only: these interfaces mirror the Promise-based D1 and KV bindings supplied by Cloudflare.
/** The subset of a D1 prepared statement the store uses. */
export interface D1StatementLike {
  bind(...values: ReadonlyArray<unknown>): D1StatementLike;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<D1ResultLike>;
  all<T = unknown>(): Promise<D1ResultLike<T>>;
}

export interface D1ResultLike<T = unknown> {
  readonly results?: ReadonlyArray<T> | undefined;
  readonly success?: boolean | undefined;
  readonly meta?:
    | {
        readonly changes?: number | undefined;
        readonly rows_written?: number | undefined;
      }
    | undefined;
}

/**
 * The native Cloudflare D1 binding.
 *
 * Alchemy's `QueryDatabase` client exposes this through its `raw` Effect, so
 * a Worker can pass `yield* db.raw` here. Wrangler's `env.DB` satisfies it
 * directly.
 */
export interface D1DatabaseLike {
  prepare(query: string): D1StatementLike;
  exec?(query: string): Promise<unknown>;
}

/** The subset of a Cloudflare KV namespace the store uses. */
export interface KVNamespaceLike {
  get<T = unknown>(key: string, type?: "text" | "json"): Promise<T | null>;
  put(
    key: string,
    value: string,
    options?: {
      readonly expirationTtl?: number | undefined;
      readonly metadata?: Readonly<Record<string, unknown>> | undefined;
    },
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: {
    readonly prefix?: string | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<{
    readonly keys: ReadonlyArray<{ readonly name: string }>;
    readonly list_complete: boolean;
    readonly cursor?: string | undefined;
  }>;
}
