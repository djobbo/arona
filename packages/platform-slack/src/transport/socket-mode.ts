import { makeEventHub, type EventHub } from "./hub";
import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";
import { SlackError, slackError } from "./errors";
import {
  SlackBlockActionBodySchema,
  SlackBlockSuggestionBodySchema,
  SlackCommandBodySchema,
  SlackEnvelopeSchema,
  SlackEventSchema,
  SlackViewClosedBodySchema,
  SlackViewSubmissionBodySchema,
} from "./schema";
import {
  SlackCommandPayload,
  SlackOptionsPayload,
  SlackViewClosedPayload,
  SlackViewSubmissionPayload,
} from "./types";
import type { SlackEvent, SlackInteractionPayload, SlackMessageEvent } from "./types";
import { makeSlackApi, SlackTimeout, type SlackApiShape } from "./web-api";

export interface SocketModeOptions {
  /** App-level token (`xapp-`) with `connections:write`. */
  readonly appToken: Redacted.Redacted<string>;
  /** Defaults to `https://slack.com/api`. */
  readonly baseUrl?: string | undefined;
  /** How long one HTTP call may wait. */
  readonly timeout?: Duration.Input | undefined;
  /** How long `start` waits for Slack's `hello` frame. */
  readonly readyTimeout?: Duration.Input | undefined;
  /** Maximum consecutive reconnect attempts before the loop gives up. */
  readonly maxReconnectAttempts?: number | undefined;
  /**
   * Interactions buffered for a subscriber before the socket reader waits.
   * Defaults to 256. A slow handler applies backpressure instead of growing an
   * unbounded queue; Slack retries an envelope it does not see acknowledged.
   */
  readonly interactionCapacity?: number | undefined;
}

/** The Socket Mode transport surface used by the Slack adapter. */
export interface SocketModeClientShape {
  /** Every `events_api` event. */
  readonly events: Stream.Stream<SlackEvent>;
  /** Message events, filtered from `events`. */
  readonly messages: Stream.Stream<SlackMessageEvent>;
  /** Block actions waiting for an acknowledgement and a handler. */
  readonly interactions: Stream.Stream<SlackInteractionPayload>;
  /** Connects and resolves when Slack sends `hello`. Idempotent. */
  readonly start: Effect.Effect<void, SlackError>;
  /** Closes the connection. Idempotent. */
  readonly stop: Effect.Effect<void>;
}

const decodeEnvelope = (text: string): typeof SlackEnvelopeSchema.Type | undefined =>
  Option.getOrUndefined(Schema.decodeOption(Schema.fromJsonString(SlackEnvelopeSchema))(text));

const decodeEvent = (value: unknown): SlackEvent | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(SlackEventSchema)(value));

const decodeCommand = (value: unknown): typeof SlackCommandBodySchema.Type | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(SlackCommandBodySchema)(value));

/**
 * Decodes an interactive payload envelope.
 *
 * Slack labels the wire type on the body, so the tag is read from a decoded
 * Schema union rather than by comparing strings in the transport.
 */
const decodeInteraction = (
  value: unknown,
):
  | {
      readonly kind: "action";
      readonly body: typeof SlackBlockActionBodySchema.Type;
    }
  | {
      readonly kind: "view_submission";
      readonly body: typeof SlackViewSubmissionBodySchema.Type;
    }
  | {
      readonly kind: "view_closed";
      readonly body: typeof SlackViewClosedBodySchema.Type;
    }
  | {
      readonly kind: "options";
      readonly body: typeof SlackBlockSuggestionBodySchema.Type;
    }
  | undefined => {
  const action = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackBlockActionBodySchema)(value),
  );
  if (action !== undefined) return { kind: "action", body: action };
  const submitted = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackViewSubmissionBodySchema)(value),
  );
  if (submitted !== undefined) return { kind: "view_submission", body: submitted };
  const closed = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackViewClosedBodySchema)(value),
  );
  if (closed !== undefined) return { kind: "view_closed", body: closed };
  const options = Option.getOrUndefined(
    Schema.decodeUnknownOption(SlackBlockSuggestionBodySchema)(value),
  );
  return options === undefined ? undefined : { kind: "options", body: options };
};

const isMessageEvent = (event: SlackEvent): event is SlackMessageEvent =>
  event.type === "message" &&
  typeof event["channel"] === "string" &&
  typeof event["ts"] === "string";

const shouldReconnect = (reason: string | undefined): boolean =>
  reason === "warning" || reason === "refresh_requested";

const ackFrame = (
  writer: Socket.Writer,
  envelopeId: string | undefined,
): Effect.Effect<void, SlackError> =>
  envelopeId === undefined
    ? Effect.void
    : writer.write(JSON.stringify({ envelope_id: envelopeId })).pipe(
        Effect.mapError((cause) =>
          slackError("slack/socket/ack", "Slack acknowledgement failed", cause, {
            code: "slack/ack",
            repair:
              "Slack expects an acknowledgement within three seconds; check the Socket Mode connection.",
            retryable: true,
          }),
        ),
      );

const handleFrame = Effect.fnUntraced(function* (
  text: string,
  writer: Socket.Writer,
  events: EventHub<SlackEvent>,
  interactions: EventHub<SlackInteractionPayload>,
  ready: Deferred.Deferred<void, SlackError>,
  resetAttempts: Effect.Effect<void>,
) {
  const envelope = decodeEnvelope(text);
  if (envelope === undefined) {
    yield* Effect.logWarning("Ignoring an unreadable Socket Mode frame");
    return "ignore";
  }

  if (envelope.type === "hello") {
    yield* resetAttempts;
    yield* Deferred.succeed(ready, undefined);
    return "ignore";
  }

  if (envelope.type === "disconnect") {
    if (shouldReconnect(envelope.reason)) return "refresh";
    return yield* slackError(
      "slack/socket/disconnect",
      `Slack closed the Socket Mode connection: ${envelope.reason ?? "unknown reason"}`,
      envelope,
      {
        code: "slack/disconnect",
        repair:
          "Re-enable Socket Mode for the app and check the app-level token scopes, then restart the client.",
        retryable: false,
      },
    );
  }

  if (envelope.type === "events_api") {
    yield* ackFrame(writer, envelope.envelope_id);
    const payload = envelope.payload;
    const event =
      payload !== undefined && payload !== null && typeof payload === "object" && "event" in payload
        ? decodeEvent(payload.event)
        : undefined;
    if (event !== undefined) yield* events.publish(event);
    return "ignore";
  }

  if (envelope.type === "interactive") {
    const interaction = decodeInteraction(envelope.payload);
    if (interaction === undefined) {
      yield* ackFrame(writer, envelope.envelope_id);
      return "ignore";
    }

    if (interaction.kind === "action") {
      const action = interaction.body.actions?.[0];
      if (action === undefined) {
        yield* ackFrame(writer, envelope.envelope_id);
        return "ignore";
      }
      yield* ackFrame(writer, envelope.envelope_id);
      yield* interactions.publish({
        action,
        body: interaction.body,
        payload: action,
        ack: Effect.void,
      });
      return "ignore";
    }

    if (interaction.kind === "view_submission") {
      yield* ackFrame(writer, envelope.envelope_id);
      yield* interactions.publish(
        new SlackViewSubmissionPayload({
          body: interaction.body,
          payload: interaction.body.view ?? {},
          ack: Effect.void,
        }),
      );
      return "ignore";
    }

    if (interaction.kind === "view_closed") {
      yield* ackFrame(writer, envelope.envelope_id);
      yield* interactions.publish(
        new SlackViewClosedPayload({
          body: interaction.body,
          payload: interaction.body.view ?? {},
          ack: Effect.void,
        }),
      );
      return "ignore";
    }

    yield* ackFrame(writer, envelope.envelope_id);
    yield* interactions.publish(
      new SlackOptionsPayload({
        body: interaction.body,
        ack: Effect.void,
      }),
    );
    return "ignore";
  }

  if (envelope.type === "slash_commands") {
    const command = decodeCommand(
      Predicate.isObject(envelope.payload)
        ? { ...envelope.payload, type: "slash_command" }
        : envelope.payload,
    );
    if (command === undefined) {
      yield* ackFrame(writer, envelope.envelope_id);
      return "ignore";
    }
    yield* ackFrame(writer, envelope.envelope_id);
    const payload = new SlackCommandPayload({
      command: command.command,
      text: command.text,
      body: command,
      ack: Effect.void,
    });
    yield* interactions.publish(payload);
    return "ignore";
  }

  // Shortcuts and unreadable frames are acknowledged so Slack does not retry
  // them. Arona only routes block actions, views and commands today.
  yield* ackFrame(writer, envelope.envelope_id);
  return "ignore";
});

const errorOf = (cause: Cause.Cause<SlackError>): SlackError => {
  const squashed = Cause.squash(cause);
  return squashed instanceof SlackError
    ? squashed
    : slackError("slack/socket", "Socket Mode connection failed", squashed, {
        code: "slack/socket",
        repair: "Check the Socket Mode URL and network, then retry.",
        retryable: true,
      });
};

/**
 * A Socket Mode connection as an Effect service.
 *
 * A supervisor owns the current connection set so a `warning` or
 * `refresh_requested` can open a replacement before the old socket is closed.
 * Each start owns its event buses and connection scope, so `stop` terminates
 * subscribers and a later `start` builds fresh buses.
 */
export class SocketModeClient extends Context.Service<SocketModeClient, SocketModeClientShape>()(
  "@arona/platform-slack/transport/SocketModeClient",
) {
  static readonly layer = (
    options: SocketModeOptions,
  ): Layer.Layer<SocketModeClient, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
    Layer.effect(
      SocketModeClient,
      Effect.gen(function* () {
        const layerScope = yield* Scope.Scope;
        const http = yield* HttpClient.HttpClient;
        const constructor = yield* Socket.WebSocketConstructor;
        const timeout =
          options.timeout === undefined
            ? yield* SlackTimeout
            : Duration.fromInputUnsafe(options.timeout);
        const api: SlackApiShape = makeSlackApi({
          token: options.appToken,
          ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
          timeout,
          http,
        });

        const eventBusRef = yield* Ref.make<EventHub<SlackEvent> | undefined>(undefined);
        const interactionBusRef = yield* Ref.make<EventHub<SlackInteractionPayload> | undefined>(
          undefined,
        );
        // A subscription created before `start` must wait for the first bus
        // instead of resolving to `Stream.empty`. Each start replaces the
        // deferred so a subscriber created after `stop` waits for the next one.
        const busReady = yield* Ref.make(yield* Deferred.make<void>());
        const controller = yield* Ref.make<Scope.Closeable | undefined>(undefined);
        const ready = yield* Ref.make<Deferred.Deferred<void, SlackError> | undefined>(undefined);
        const fatal = yield* Ref.make<Deferred.Deferred<void, SlackError> | undefined>(undefined);
        const running = yield* Ref.make(false);
        const closing = yield* Ref.make(false);
        const attempts = yield* Ref.make(0);
        const maxAttempts = options.maxReconnectAttempts ?? 8;
        const readyTimeout = options.readyTimeout ?? Duration.seconds(30);

        const waitForBus = <A>(ref: Ref.Ref<EventHub<A> | undefined>): Effect.Effect<EventHub<A>> =>
          Effect.gen(function* () {
            while (true) {
              yield* Deferred.await(yield* Ref.get(busReady));
              const bus = yield* Ref.get(ref);
              if (bus !== undefined) return bus;
            }
          });

        const events = Stream.unwrap(waitForBus(eventBusRef).pipe(Effect.map((bus) => bus.events)));
        const interactions = Stream.unwrap(
          waitForBus(interactionBusRef).pipe(Effect.map((bus) => bus.events)),
        );

        const cleanup: Effect.Effect<void> = Effect.gen(function* () {
          const scope = yield* Ref.getAndSet(controller, undefined);
          const waiting = yield* Ref.getAndSet(ready, undefined);
          const failed = yield* Ref.getAndSet(fatal, undefined);
          const eventBus = yield* Ref.getAndSet(eventBusRef, undefined);
          const interactionBus = yield* Ref.getAndSet(interactionBusRef, undefined);
          yield* Ref.set(busReady, yield* Deferred.make<void>());
          yield* Ref.set(running, false);
          if (eventBus !== undefined) yield* eventBus.end;
          if (interactionBus !== undefined) yield* interactionBus.end;
          if (waiting !== undefined) yield* Deferred.interrupt(waiting);
          if (failed !== undefined) yield* Deferred.interrupt(failed);
          if (scope !== undefined) yield* Scope.close(scope, Exit.void);
        });

        const stop: Effect.Effect<void> = Effect.gen(function* () {
          yield* Ref.set(closing, true);
          yield* cleanup;
        });

        const consumeConnection = (
          signal: Deferred.Deferred<void, SlackError>,
          retiring: Ref.Ref<boolean>,
          eventBus: EventHub<SlackEvent>,
          interactionBus: EventHub<SlackInteractionPayload>,
          refresh: Queue.Queue<void>,
        ): Effect.Effect<void, SlackError> =>
          Effect.gen(function* () {
            const { url } = yield* api.call("apps.connections.open", {}).pipe(
              Effect.flatMap((response) =>
                typeof response.url === "string" && response.url.length > 0
                  ? Effect.succeed({ url: response.url })
                  : Effect.fail(
                      slackError(
                        "slack/apps.connections.open",
                        "Slack did not return a Socket Mode URL",
                        response,
                        {
                          code: "slack/socket-mode-url",
                          repair:
                            "Enable Socket Mode and use an app-level token with the connections:write scope.",
                          retryable: false,
                        },
                      ),
                    ),
              ),
            );

            return yield* Effect.scoped(
              Effect.gen(function* () {
                const socket = yield* Socket.makeWebSocket(url);
                const { pull } = yield* socket.reader;
                const writer = yield* socket.writer;
                while (true) {
                  const frames = yield* pull;
                  for (const frame of frames) {
                    const text =
                      typeof frame === "string" ? frame : new TextDecoder().decode(frame);
                    const outcome = yield* handleFrame(
                      text,
                      writer,
                      eventBus,
                      interactionBus,
                      signal,
                      Ref.set(attempts, 0),
                    );
                    if (outcome === "refresh") {
                      yield* Ref.set(retiring, true);
                      yield* Queue.offer(refresh, undefined);
                    }
                  }
                }
              }),
            ).pipe(Effect.provideService(Socket.WebSocketConstructor, constructor));
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof SlackError
                ? cause
                : slackError("slack/socket", "Socket Mode connection failed", cause, {
                    code: "slack/socket",
                    repair: "Check the Socket Mode URL and network, then retry.",
                    retryable: true,
                  }),
            ),
          );

        const runConnection = (
          signal: Deferred.Deferred<void, SlackError>,
          retiring: Ref.Ref<boolean>,
          eventBus: EventHub<SlackEvent>,
          interactionBus: EventHub<SlackInteractionPayload>,
          refresh: Queue.Queue<void>,
        ): Effect.Effect<void> =>
          consumeConnection(signal, retiring, eventBus, interactionBus, refresh).pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                const isClosing = yield* Ref.get(closing);
                const isRetiring = yield* Ref.get(retiring);
                if (isClosing || isRetiring) {
                  yield* Effect.logDebug("Slack Socket Mode connection retired", cause);
                  return;
                }
                const error = errorOf(cause);
                if (!error.retryable) {
                  yield* Ref.set(running, false);
                  yield* Deferred.fail(signal, error);
                  const failed = yield* Ref.get(fatal);
                  if (failed !== undefined) yield* Deferred.fail(failed, error);
                  return;
                }
                const failures = yield* Ref.updateAndGet(attempts, (count) => count + 1);
                if (failures > maxAttempts) {
                  yield* Ref.set(running, false);
                  yield* Deferred.fail(signal, error);
                  const failed = yield* Ref.get(fatal);
                  if (failed !== undefined) yield* Deferred.fail(failed, error);
                  return;
                }
                const delay = Duration.millis(Math.min(500 * 2 ** (failures - 1), 30_000));
                yield* Effect.logWarning(
                  `Slack Socket Mode reconnect attempt ${failures} in ${Duration.toMillis(delay)}ms`,
                );
                yield* Effect.sleep(delay);
                yield* Queue.offer(refresh, undefined);
              }),
            ),
          );

        const supervise = (
          scope: Scope.Scope,
          signal: Deferred.Deferred<void, SlackError>,
          eventBus: EventHub<SlackEvent>,
          interactionBus: EventHub<SlackInteractionPayload>,
          refresh: Queue.Queue<void>,
        ): Effect.Effect<void, SlackError> =>
          Effect.gen(function* () {
            const spawn = Effect.gen(function* () {
              const retiring = yield* Ref.make(false);
              yield* Effect.forkIn(scope)(
                runConnection(signal, retiring, eventBus, interactionBus, refresh),
              );
            });

            yield* spawn;
            return yield* Effect.race(
              Queue.take(refresh).pipe(Effect.andThen(spawn), Effect.forever),
              Deferred.await(signal).pipe(Effect.andThen(Effect.never)),
            );
          });

        const start: Effect.Effect<void, SlackError> = Effect.gen(function* () {
          const alreadyRunning = yield* Ref.getAndSet(running, true);
          if (alreadyRunning) {
            const signal = yield* Ref.get(ready);
            const failed = yield* Ref.get(fatal);
            if (signal !== undefined) {
              yield* Effect.race(
                Deferred.await(signal),
                failed === undefined
                  ? Effect.never
                  : Deferred.await(failed).pipe(Effect.andThen(Effect.never)),
              );
            }
            return;
          }

          yield* Ref.set(closing, false);
          yield* Ref.set(attempts, 0);
          const scope = yield* Scope.make();
          const signal = yield* Deferred.make<void, SlackError>();
          const failed = yield* Deferred.make<void, SlackError>();
          const refresh = yield* Queue.unbounded<void>();
          const eventBus = yield* makeEventHub<SlackEvent>({
            capacity: 1_024,
            // A slow consumer is real backpressure: dropping an event that was
            // already acked loses a user's message forever.
            overflow: "suspend",
          }).pipe(Effect.provideService(Scope.Scope, scope));
          const interactionBus = yield* makeEventHub<SlackInteractionPayload>({
            capacity: options.interactionCapacity ?? 256,
            overflow: "suspend",
          }).pipe(Effect.provideService(Scope.Scope, scope));

          yield* Ref.set(controller, scope);
          yield* Ref.set(ready, signal);
          yield* Ref.set(fatal, failed);
          yield* Ref.set(eventBusRef, eventBus);
          yield* Ref.set(interactionBusRef, interactionBus);
          yield* Deferred.succeed(yield* Ref.get(busReady), undefined);

          // A fatal event after `start` returned must still release resources.
          yield* Effect.forkIn(layerScope)(
            Deferred.await(failed).pipe(
              Effect.catchIf(
                (error): error is SlackError => error instanceof SlackError,
                () => cleanup,
              ),
            ),
          );
          yield* Effect.forkIn(scope)(supervise(scope, signal, eventBus, interactionBus, refresh));

          yield* Effect.race(
            Deferred.await(signal),
            Deferred.await(failed).pipe(Effect.andThen(Effect.never)),
          ).pipe(
            Effect.timeoutOrElse({
              duration: readyTimeout,
              orElse: () =>
                Effect.fail(
                  slackError(
                    "slack/socket/ready",
                    `Slack Socket Mode did not become ready within ${Duration.toMillis(readyTimeout)}ms`,
                    new Error("Socket Mode ready timeout"),
                    {
                      code: "slack/socket-ready",
                      repair:
                        "Check the app-level token, Socket Mode settings and network, then retry.",
                      retryable: true,
                    },
                  ),
                ),
            }),
            Effect.onError(() => cleanup),
          );
        });

        yield* Effect.addFinalizer(() => stop);
        return SocketModeClient.of({
          events,
          messages: events.pipe(Stream.filter(isMessageEvent)),
          interactions,
          start,
          stop,
        });
      }),
    );
}
