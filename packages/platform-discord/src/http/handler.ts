import { Reliability } from "@arona/core";
import * as dfx from "../transport/types";
import { MessageFlags } from "../transport/types";
import {
  Bytes,
  Cause,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";
import { InteractionsClient, type InteractionsClientShape } from "../client/core";
import { DiscordRest, type DiscordRestShape } from "../rest";
import { RestInteraction } from "./interaction";
import {
  parseRawInteraction,
  InteractionResponseType,
  type DiscordInteractionResponse,
  type RawDiscordInteraction,
} from "./raw";
import { verifyDiscordSignature } from "../transport/signature";

const EPHEMERAL_FLAG = MessageFlags.Ephemeral;

/** A response body could not be read to store a replayable interaction reply. */
class ResponseBodyError extends Schema.TaggedError<
  ResponseBodyError,
  { readonly brand: unique symbol }
>()("ResponseBodyError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * Discord interaction payloads are small. Reject larger bodies before
 * signature verification so an unauthenticated caller cannot make the Worker
 * allocate an unbounded string. The value is a safety bound, not a measured
 * Discord limit.
 */
const DEFAULT_MAX_INTERACTION_BODY_BYTES = 1_048_576;

/**
 * How old a signed Discord request may be.
 *
 * The Ed25519 signature covers the timestamp and the body, but it does not
 * expire: without a freshness check a captured request can be replayed later.
 * The interaction token inside the body expires quickly, yet the handler still
 * runs the command or component before Discord rejects the response, so the
 * business action would repeat. Five minutes matches Slack's receiver.
 */
const DEFAULT_MAX_SIGNATURE_AGE_MS = 5 * 60_000;

/**
 * How long inline mode may spend producing its first response before it
 * acknowledges with a deferred callback. Discord's callback deadline is three
 * seconds; leaving roughly a second for the round trip and a slow component
 * keeps the interaction from failing outright.
 */
const DEFAULT_FIRST_FRAME_TIMEOUT_MS = 2_000;

/**
 * How long the handler may spend reading one request body.
 *
 * Body reading runs before signature verification, so without a deadline a
 * client that opens a request and trickles bytes occupies one fiber until the
 * runtime's own request timeout. The bound is generous for a 1 MiB body and
 * short enough that a stalled request releases its fiber.
 */
const DEFAULT_BODY_READ_TIMEOUT_MS = 10_000;

/**
 * Interactions the admission gate lets execute at once by default.
 *
 * One permit is not a correctness requirement: the session lease and
 * compare-and-set serialize the state an interaction shares, and unrelated
 * interactions were never serialized on the gateway transport. A single permit
 * here reintroduces the process-wide lock that let one slow request block every
 * other interaction, so the default is a bound, not a queue of one.
 */
const DEFAULT_INTERACTION_CONCURRENCY = 8;

const BodyReadError = {
  tooLarge: "arona/http/body-too-large",
  unreadable: "arona/http/body-unreadable",
} as const;

/** A response captured so a redelivered interaction can replay it. */
export interface StoredResponse {
  readonly status: number;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly body: string;
}

/**
 * Deduplicates interaction work by interaction id.
 *
 * This is the process-local delivery ledger: the first delivery for an id runs
 * the route and its response is replayed to later or concurrent deliveries.
 * It is not the durable authority. A session interaction also commits
 * `lastInteractionId` under the session lease, which covers a cold process or a
 * second isolate where this ledger is empty.
 */
export type InteractionDedupe = Reliability.SingleFlight<string, StoredResponse, never>;

/** Bounds how many interactions are executing or queued at once. */
export type InteractionGate = Reliability.Gate;

/** Tracks detached interaction work so shutdown can wait for it. */
export type InteractionDrain = Reliability.Drain;

/** The public HTTP handler options. */
export interface DiscordInteractionsHandlerOptions {
  readonly client: InteractionsClientShape;
  /** The application's Ed25519 public key, hex. */
  readonly publicKey: string;
  /**
   * Override signature verification on runtimes without Node's `crypto`,
   * such as a WebCrypto-based Cloudflare adapter.
   */
  readonly verify?:
    | ((options: {
        readonly publicKey: string;
        readonly signature: string;
        readonly timestamp: string;
        readonly body: string;
      }) => Effect.Effect<boolean>)
    | undefined;
  /**
   * Acknowledge first and process in the background. This supports slow work
   * but cannot open modals: a modal must be the initial response.
   */
  readonly defer?: boolean | undefined;
  /**
   * How long inline mode waits for its first response before switching to a
   * deferred ack and finishing through REST. Defaults to 2 seconds; pass
   * `false` to disable the budget. A modal cannot use the deferred fallback.
   */
  readonly firstFrameTimeout?: number | false | undefined;
  /**
   * Registers background work with the host runtime, such as Cloudflare's
   * `ctx.waitUntil` or a serverless request scope. Without it the work is
   * forked on the handler's runtime.
   */
  readonly background?: ((work: Effect.Effect<void>) => Effect.Effect<void>) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
  /** Maximum body bytes accepted before signature verification. Defaults to 1 MiB. */
  readonly maxBodyBytes?: number | undefined;
  /**
   * How long the handler waits for a request body before answering `408`.
   * Defaults to 10 seconds. Pass `false` only when the runtime enforces its own
   * request deadline before this handler runs.
   */
  readonly bodyTimeout?: Duration.Input | false | undefined;
  /**
   * Maximum age of the `X-Signature-Timestamp` header. Defaults to five
   * minutes. Pass `false` only for a runtime that enforces replay protection in
   * front of the handler.
   */
  readonly maxSignatureAgeMs?: number | false | undefined;
  /** Handles autocomplete interactions; return the suggested choices. */
  readonly autocomplete?: (
    interaction: RestInteraction,
  ) => Effect.Effect<ReadonlyArray<{ readonly name: string; readonly value: string | number }>>;
  /**
   * Deduplicates redelivered interactions by id and replays the first response.
   * Discord retries a callback it did not see; without this the command runs a
   * second time.
   *
   * Build it once per process or isolate. Session interactions additionally
   * record their id durably, so a cold process still refuses a duplicate after
   * this in-memory ledger is lost.
   */
  readonly dedupe?: InteractionDedupe | undefined;
  /** Bounds executing and queued interactions; full gates answer `429`. */
  readonly gate?: InteractionGate | undefined;
  /** Tracks detached work so a graceful shutdown can wait for it. */
  readonly drain?: InteractionDrain | undefined;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const captureResponse = (response: Response): Effect.Effect<StoredResponse> =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: (cause) =>
      new ResponseBodyError({
        message: "Failed to read an interaction response body for dedupe",
        cause,
      }),
  }).pipe(
    Effect.orDie,
    Effect.map((body) => ({
      status: response.status,
      headers: Array.from(response.headers.entries()).map(
        ([name, value]) => [name, value] as const,
      ),
      body,
    })),
  );

const restoreResponse = (stored: StoredResponse): Response => {
  const headers = new Headers();
  for (const [name, value] of stored.headers) headers.append(name, value);
  return new Response(stored.body, { status: stored.status, headers });
};

/** Answers a full gate with `429` so Discord retries instead of dropping it. */
const shedResponse = (): Response =>
  new Response(null, { status: 429, headers: { "Retry-After": "1" } });

/** Registers work with the drain, dropping it once shutdown started. */
const admitted = <A, E, R>(
  options: DiscordInteractionsHandlerOptions,
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  options.drain === undefined
    ? work
    : options.drain.track(work).pipe(
        Effect.catchIf(
          (error: E | Reliability.DrainClosed): error is Reliability.DrainClosed =>
            error instanceof Reliability.DrainClosed,
          (error) => Effect.logWarning(error.message).pipe(Effect.andThen(Effect.interrupt)),
        ),
      );

const defaultResponse = (raw: RawDiscordInteraction): DiscordInteractionResponse =>
  raw.type === 2
    ? {
        type: InteractionResponseType.channelMessage,
        data: { content: "This command did not produce a response.", flags: EPHEMERAL_FLAG },
      }
    : raw.type === 4
      ? { type: InteractionResponseType.autocomplete, data: { choices: [] } }
      : { type: InteractionResponseType.deferredUpdate };

type RequestErrorHandler = (error: unknown) => void;

const requestErrorHandler = (options: DiscordInteractionsHandlerOptions): RequestErrorHandler =>
  options.onError ?? ((error) => console.error(error));

const autocompleteResponse = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const interaction = new RestInteraction({
      raw,
      client: options.client,
      rest,
      mode: "inline",
      respond: () => Effect.void,
    });
    if (options.autocomplete === undefined) {
      return json({ type: InteractionResponseType.autocomplete, data: { choices: [] } });
    }
    const choices = yield* options.autocomplete(interaction).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          onError(Cause.squash(cause));
          return [];
        }),
      ),
    );
    return json({ type: InteractionResponseType.autocomplete, data: { choices } });
  });

const deferredResponse = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const ack: DiscordInteractionResponse = {
      type:
        raw.type === dfx.InteractionTypes.APPLICATION_COMMAND
          ? InteractionResponseType.deferredChannelMessage
          : InteractionResponseType.deferredUpdate,
    };
    const interaction = new RestInteraction({
      raw,
      client: options.client,
      rest,
      mode: "deferred",
      respond: () => Effect.void,
      initialResponseSent: true,
    });
    const work = admitted(
      options,
      options.client.handleInteraction(interaction, { fresh: true }).pipe(
        Effect.ensuring(
          (options.client.closeResponseRoots ?? options.client.closeRoots).pipe(
            Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            onError(Cause.squash(cause));
          }),
        ),
      ),
    );
    yield* options.background === undefined
      ? Effect.forkDetach(work).pipe(Effect.asVoid)
      : options.background(work);
    return json(ack);
  });

const deferredAck = (raw: RawDiscordInteraction): DiscordInteractionResponse => ({
  type:
    raw.type === dfx.InteractionTypes.APPLICATION_COMMAND
      ? InteractionResponseType.deferredChannelMessage
      : InteractionResponseType.deferredUpdate,
});

const failureResponse = (response: Ref.Ref<DiscordInteractionResponse | undefined>) =>
  Ref.update(
    response,
    (current) =>
      current ?? {
        type: InteractionResponseType.channelMessage,
        data: {
          content: "This interaction failed. Please try again.",
          flags: EPHEMERAL_FLAG,
        },
      },
  );

const runInteractionWork = (
  options: DiscordInteractionsHandlerOptions,
  interaction: RestInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Exit.Exit<void>> =>
  admitted(
    options,
    options.client
      .handleInteraction(interaction, { fresh: true })
      .pipe(
        Effect.ensuring(
          (options.client.closeResponseRoots ?? options.client.closeRoots).pipe(
            Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
          ),
        ),
      ),
  ).pipe(Effect.exit);

const inlineResponse = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const response = yield* Ref.make<DiscordInteractionResponse | undefined>(undefined);
    const interaction = new RestInteraction({
      raw,
      client: options.client,
      rest,
      mode: "inline",
      respond: (next) => Ref.update(response, (current) => current ?? next),
    });

    const budget =
      options.firstFrameTimeout === false
        ? undefined
        : (options.firstFrameTimeout ?? DEFAULT_FIRST_FRAME_TIMEOUT_MS);

    if (budget === undefined) {
      const exit = yield* runInteractionWork(options, interaction, onError);
      if (Exit.isFailure(exit)) {
        onError(Cause.squash(exit.cause));
        yield* failureResponse(response);
      }
      return json((yield* Ref.get(response)) ?? defaultResponse(raw));
    }

    // Detach so a slow first frame can keep working after the HTTP response.
    const finished = yield* Deferred.make<Exit.Exit<void>>();
    const fiber = yield* Effect.forkDetach(
      runInteractionWork(options, interaction, onError).pipe(
        Effect.flatMap((exit) => Deferred.succeed(finished, exit)),
      ),
    );
    const settled = yield* Deferred.await(finished).pipe(
      Effect.timeoutOption(Duration.millis(budget)),
    );

    if (Option.isSome(settled)) {
      if (Exit.isFailure(settled.value)) {
        onError(Cause.squash(settled.value.cause));
        yield* failureResponse(response);
      }
      return json((yield* Ref.get(response)) ?? defaultResponse(raw));
    }

    // The work may have produced the initial response just before the budget
    // expired; returning a second callback would be rejected by Discord.
    const current = yield* Ref.get(response);
    if (current !== undefined) return json(current);

    yield* interaction.deferAfterTimeout();
    if (options.background !== undefined) {
      yield* options.background(Fiber.join(fiber).pipe(Effect.asVoid));
    }
    return json(deferredAck(raw));
  });

type ReadBodyResult =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "tooLarge" }
  | { readonly kind: "unreadable" };

const readBody = (request: Request, limit: number): Effect.Effect<ReadBodyResult> =>
  Effect.suspend(() => {
    const body = request.body;
    if (body === null) return Effect.succeed({ kind: "text" as const, value: "" });
    return Stream.fromReadableStream({
      evaluate: () => body,
      onError: () => BodyReadError.unreadable,
    }).pipe(
      Stream.runFoldEffect(
        () => ({ chunks: [] as Array<Uint8Array>, total: 0 }),
        (state, chunk) => {
          state.total += chunk.byteLength;
          if (state.total > limit) {
            return Effect.fail(BodyReadError.tooLarge);
          }
          state.chunks.push(chunk);
          return Effect.succeed(state);
        },
      ),
      Effect.map(({ chunks }) => ({
        kind: "text" as const,
        value: new TextDecoder().decode(Bytes.concat(chunks)),
      })),
      Effect.catch((error) =>
        Effect.succeed(
          error === BodyReadError.tooLarge
            ? ({ kind: "tooLarge" } as const)
            : ({ kind: "unreadable" } as const),
        ),
      ),
    );
  });

const readInteraction = (
  options: DiscordInteractionsHandlerOptions,
  request: Request,
): Effect.Effect<RawDiscordInteraction | Response> =>
  Effect.gen(function* () {
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    const limit = options.maxBodyBytes ?? DEFAULT_MAX_INTERACTION_BODY_BYTES;
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > limit) {
      return new Response("Payload Too Large", { status: 413 });
    }

    const signature = request.headers.get("x-signature-ed25519") ?? "";
    const timestamp = request.headers.get("x-signature-timestamp") ?? "";

    const maxAge =
      options.maxSignatureAgeMs === undefined
        ? DEFAULT_MAX_SIGNATURE_AGE_MS
        : options.maxSignatureAgeMs;
    if (maxAge !== false) {
      const signedAt = Number(timestamp);
      if (!Number.isFinite(signedAt)) {
        return new Response("invalid request signature", { status: 401 });
      }
      // A wall clock, not the Effect test clock: this is an external signature
      // header minted by Discord, so it has to be compared with real time even
      // when the handler runs under a controlled clock.
      const now = DateTime.toEpochMillis(DateTime.nowUnsafe());
      if (Math.abs(Math.floor(now / 1000) - signedAt) > Math.floor(maxAge / 1000)) {
        return new Response("invalid request signature", { status: 401 });
      }
    }

    const body = yield* options.bodyTimeout === false
      ? readBody(request, limit).pipe(Effect.asSome)
      : readBody(request, limit).pipe(
          Effect.timeoutOption(options.bodyTimeout ?? DEFAULT_BODY_READ_TIMEOUT_MS),
        );
    if (Option.isNone(body)) return new Response("Request Timeout", { status: 408 });
    if (body.value.kind === "tooLarge") return new Response("Payload Too Large", { status: 413 });
    if (body.value.kind === "unreadable") return new Response("Bad Request", { status: 400 });
    const verifyRequest = options.verify ?? verifyDiscordSignature;
    const valid = yield* verifyRequest({
      publicKey: options.publicKey,
      signature,
      timestamp,
      body: body.value.value,
    });
    if (!valid) return new Response("invalid request signature", { status: 401 });

    const raw = parseRawInteraction(body.value.value);
    return raw ?? new Response("invalid JSON", { status: 400 });
  });

const routeInteraction = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> => {
  if (raw.type === dfx.InteractionTypes.PING) {
    return Effect.succeed(json({ type: InteractionResponseType.pong }));
  }
  if (raw.type === dfx.InteractionTypes.APPLICATION_COMMAND_AUTOCOMPLETE) {
    return autocompleteResponse(options, rest, raw, onError);
  }
  if (options.defer === true) {
    return deferredResponse(options, rest, raw, onError);
  }
  return inlineResponse(options, rest, raw, onError);
};

/**
 * A Fetch API handler for Discord's Interactions Endpoint URL.
 *
 * Inline mode processes before responding, so it can return modals and the
 * first message/update as the initial response. Deferred mode acknowledges
 * immediately and finishes through REST; use it for slow work and prefer an
 * interaction flow that does not open modals.
 */
export const createInteractionsHandler =
  (options: DiscordInteractionsHandlerOptions) =>
  (request: Request): Effect.Effect<Response, never, DiscordRest> =>
    Effect.gen(function* () {
      const rest = yield* DiscordRest;
      const raw = yield* readInteraction(options, request);
      if (raw instanceof Response) return raw;

      const onError = requestErrorHandler(options);
      const route = (): Effect.Effect<Response> => routeInteraction(options, rest, raw, onError);

      // Dedupe is the single authority for running an interaction: the first
      // delivery for an id runs the route and its response is stored; a
      // concurrent duplicate joins that run, and a later duplicate replays the
      // stored response. Work is never started from a duplicate.
      const dedupe = options.dedupe;
      const respond =
        dedupe === undefined || raw.type === dfx.InteractionTypes.PING
          ? route
          : () =>
              dedupe
                .run(raw.id, route().pipe(Effect.flatMap(captureResponse)))
                .pipe(Effect.map(restoreResponse));

      // Admission wraps the delivery path, so a shed response is produced
      // outside dedupe and can never be cached and replayed to a retry.
      const work = respond();

      if (
        options.gate === undefined ||
        raw.type === dfx.InteractionTypes.PING ||
        raw.type === dfx.InteractionTypes.APPLICATION_COMMAND_AUTOCOMPLETE
      ) {
        return yield* work;
      }
      return yield* options.gate
        .run(work)
        .pipe(
          Effect.catchTag("GateOverflow", (error) =>
            Effect.logWarning(error.message).pipe(Effect.as(shedResponse())),
          ),
        );
    });

/** The HTTP interactions handler as a service. */
export interface InteractionsShape {
  handle(request: Request): Effect.Effect<Response>;
}

/** Tuning for the per-process dedupe, admission, and drain. */
export interface InteractionReliabilityOptions {
  /**
   * Interactions allowed to execute at once. Defaults to 8.
   *
   * This is not a serialization switch. A process-wide lock made one slow
   * request block every other interaction even before authentication; each
   * session's lease and compare-and-set already serialize the state they
   * share, so independent interactions should run together. The bound exists
   * to cap concurrency, and `capacity` caps the whole admitted population.
   */
  readonly concurrency?: number | undefined;
  /** Interactions allowed to execute or queue. Defaults to 64. */
  readonly capacity?: number | undefined;
  /** Dedupe entries retained. Defaults to 1000. */
  readonly dedupeCapacity?: number | undefined;
  /** How long a replayed interaction response stays valid. Defaults to 15 minutes. */
  readonly dedupeTtl?: Duration.Input | undefined;
  /** How long shutdown waits for detached interaction work. Defaults to 10 seconds. */
  readonly drainTimeout?: Duration.Input | undefined;
}

/** The reliability state an HTTP endpoint builds once and reuses per request. */
export interface InteractionReliability {
  readonly gate: InteractionGate;
  readonly dedupe: InteractionDedupe;
  readonly drain: InteractionDrain;
}

/**
 * Builds the gate, dedupe cache, and drain an HTTP endpoint should keep for its
 * whole lifetime. Build it once per process or Cloudflare isolate; rebuilding
 * it per request forgets which interactions were already answered.
 */
export const makeInteractionReliability = (
  options: InteractionReliabilityOptions = {},
): Effect.Effect<InteractionReliability> =>
  Effect.gen(function* () {
    const gate = yield* Reliability.makeGate({
      concurrency: options.concurrency ?? DEFAULT_INTERACTION_CONCURRENCY,
      capacity: options.capacity ?? 64,
    });
    const dedupe = yield* Reliability.makeSingleFlight<string, StoredResponse, never>({
      capacity: options.dedupeCapacity ?? 1_000,
      timeToLive: options.dedupeTtl ?? Duration.minutes(15),
    });
    const drain = yield* Reliability.makeDrain({
      timeout: options.drainTimeout ?? Duration.seconds(10),
    });
    return { gate, dedupe, drain };
  });

/** Tuning for the layer's dedupe, admission, and drain in one place. */
export interface InteractionsLayerOptions
  extends
    Omit<DiscordInteractionsHandlerOptions, "client" | "dedupe" | "gate" | "drain">,
    InteractionReliabilityOptions {}

export class Interactions extends Context.Service<Interactions, InteractionsShape>()(
  "@arona/platform-discord/http/Interactions",
) {
  /**
   * Builds the handler from the client and REST services, with per-process
   * interaction dedupe, bounded admission, and a drain on shutdown.
   */
  static readonly layer = (
    options: InteractionsLayerOptions,
  ): Layer.Layer<Interactions, never, InteractionsClient | DiscordRest> =>
    Layer.effect(
      Interactions,
      Effect.gen(function* () {
        const client = yield* InteractionsClient;
        const rest = yield* DiscordRest;
        const { gate, dedupe, drain } = yield* makeInteractionReliability(options);
        yield* Effect.addFinalizer(() => drain.drain);

        // There is deliberately no process-wide lock around the handler. Body
        // reading and signature verification run outside the gate, so a slow or
        // unauthenticated request cannot serialize the endpoint; the gate only
        // bounds admitted interaction work and sheds beyond its capacity.
        const handler = createInteractionsHandler({
          ...options,
          client,
          gate,
          dedupe,
          drain,
        });
        return Interactions.of({
          handle: (request) => handler(request).pipe(Effect.provideService(DiscordRest, rest)),
        });
      }),
    );
}
