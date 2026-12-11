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

const BodyReadError = {
  tooLarge: "arona/http/body-too-large",
  unreadable: "arona/http/body-unreadable",
} as const;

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
   * Maximum age of the `X-Signature-Timestamp` header. Defaults to five
   * minutes. Pass `false` only for a runtime that enforces replay protection in
   * front of the handler.
   */
  readonly maxSignatureAgeMs?: number | false | undefined;
  /** Handles autocomplete interactions; return the suggested choices. */
  readonly autocomplete?: (
    interaction: RestInteraction,
  ) => Effect.Effect<ReadonlyArray<{ readonly name: string; readonly value: string | number }>>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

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
    const work = options.client.handleInteraction(interaction, { fresh: true }).pipe(
      Effect.ensuring(
        options.client.closeRoots.pipe(
          Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          onError(Cause.squash(cause));
        }),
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
  options.client
    .handleInteraction(interaction, { fresh: true })
    .pipe(
      Effect.ensuring(
        options.client.closeRoots.pipe(
          Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
        ),
      ),
      Effect.exit,
    );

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

const readBody = (request: Request, limit: number): Effect.Effect<string | undefined> =>
  Effect.suspend(() => {
    const body = request.body;
    if (body === null) return Effect.succeed("");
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
      Effect.map(({ chunks }) => new TextDecoder().decode(Bytes.concat(chunks))),
      Effect.orElseSucceed(() => undefined),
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

    const body = yield* readBody(request, limit);
    if (body === undefined) return new Response("Payload Too Large", { status: 413 });
    const verifyRequest = options.verify ?? verifyDiscordSignature;
    const valid = yield* verifyRequest({
      publicKey: options.publicKey,
      signature,
      timestamp,
      body,
    });
    if (!valid) return new Response("invalid request signature", { status: 401 });

    const raw = parseRawInteraction(body);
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
      return yield* routeInteraction(options, rest, raw, requestErrorHandler(options));
    });

/** The HTTP interactions handler as a service. */
interface InteractionsShape {
  handle(request: Request): Effect.Effect<Response>;
}

export class Interactions extends Context.Service<Interactions, InteractionsShape>()(
  "@arona/platform-discord/http/Interactions",
) {
  /** Builds the handler from the client and REST services. */
  static readonly layer = (
    options: Omit<DiscordInteractionsHandlerOptions, "client">,
  ): Layer.Layer<Interactions, never, InteractionsClient | DiscordRest> =>
    Layer.effect(
      Interactions,
      Effect.gen(function* () {
        const client = yield* InteractionsClient;
        const rest = yield* DiscordRest;
        const handler = createInteractionsHandler({ ...options, client });
        // Requests are independent Effects; the per-session lease and each
        // root's semaphore already serialize the state they share. A single
        // permit here made one slow (even unauthenticated) request block every
        // other interaction for the process.
        return Interactions.of({
          handle: (request) => handler(request).pipe(Effect.provideService(DiscordRest, rest)),
        });
      }),
    );
}
