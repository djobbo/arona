import * as dfx from "dfx/types";
import { MessageFlags } from "dfx/types";
import { Cause, Context, Effect, Exit, Layer, Ref, Semaphore } from "effect";
import { InteractionsClient, type InteractionsClientShape } from "../client/core";
import { DiscordRest, type DiscordRestShape } from "../rest";
import { RestInteraction } from "./interaction";
import {
  parseRawInteraction,
  InteractionResponseType,
  type DiscordInteractionResponse,
  type RawDiscordInteraction,
} from "./raw";
import { verifyDiscordSignature } from "./signature";

const EPHEMERAL_FLAG = MessageFlags.Ephemeral;

/**
 * Discord interaction payloads are small. Reject larger bodies before
 * signature verification so an unauthenticated caller cannot make the Worker
 * allocate an unbounded string. The value is a safety bound, not a measured
 * Discord limit.
 */
const DEFAULT_MAX_INTERACTION_BODY_BYTES = 1_048_576;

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
   * Registers background work with the host runtime, such as Cloudflare's
   * `ctx.waitUntil` or a serverless request scope. Without it the work is
   * forked on the handler's runtime.
   */
  readonly background?: ((work: Effect.Effect<void>) => Effect.Effect<void>) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
  /** Maximum body bytes accepted before signature verification. Defaults to 1 MiB. */
  readonly maxBodyBytes?: number | undefined;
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

    const exit = yield* Effect.exit(
      options.client
        .handleInteraction(interaction, { fresh: true })
        .pipe(
          Effect.ensuring(
            options.client.closeRoots.pipe(
              Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
            ),
          ),
        ),
    );

    if (Exit.isFailure(exit)) {
      onError(Cause.squash(exit.cause));
      yield* Ref.update(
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
    }

    return json((yield* Ref.get(response)) ?? defaultResponse(raw));
  });

const readBody = (request: Request, limit: number): Effect.Effect<string | undefined> =>
  Effect.tryPromise({
    try: async () => {
      if (request.body === null) return "";
      const reader = request.body.getReader();
      const chunks: Array<Uint8Array> = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > limit) {
            await reader.cancel();
            return undefined;
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }

      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder().decode(body);
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));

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

    const body = yield* readBody(request, limit);
    if (body === undefined) return new Response("Payload Too Large", { status: 413 });
    const signature = request.headers.get("x-signature-ed25519") ?? "";
    const timestamp = request.headers.get("x-signature-timestamp") ?? "";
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
export interface InteractionsShape {
  handle(request: Request): Effect.Effect<Response>;
}

export class Interactions extends Context.Service<Interactions, InteractionsShape>()(
  "@arona/platform-discord/Interactions",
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
        const lock = Semaphore.makeUnsafe(1);
        return Interactions.of({
          handle: (request) =>
            lock.withPermits(1)(handler(request).pipe(Effect.provideService(DiscordRest, rest))),
        });
      }),
    );
}
