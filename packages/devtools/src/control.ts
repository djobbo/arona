import {
  type Controllable,
  Controllables,
  type ControllablesShape,
  type Dispatched,
} from "@arona/core";
import * as Control from "@effect/ui-devtools/Control";
import { Effect, Layer, PubSub, Schedule, Schema, Stream } from "effect";
import * as Socket from "effect/socket/Socket";

const outcomeOf = (outcome: Dispatched): Control.Outcome => {
  switch (outcome._tag) {
    case "Updated":
      return { _tag: "Updated", seq: outcome.seq };
    case "Failed":
      return { _tag: "Failed", seq: outcome.seq };
    case "Ignored":
      return { _tag: "Ignored", reason: outcome.reason };
  }
};

const codecOf = (schema: Schema.Top) => Schema.toCodecJson(schema as Schema.Codec<unknown>);

const handle = (
  roots: ReadonlyMap<string, Controllable>,
  request: Control.Request,
): Effect.Effect<Schema.Json, string> => {
  if (request._tag === "Resume") return Effect.succeed(null);
  if (request._tag === "SetRecording") return Effect.succeed([]);
  if (request._tag === "Find") {
    return Effect.succeed({ total: 0, matches: [] });
  }
  const root = roots.get(request.session);
  if (root === undefined) {
    return Effect.fail("No session " + request.session);
  }
  if (request._tag === "Show") {
    return Effect.succeed({
      fellBack: [],
      fallbacks: [],
      skipped: [],
    });
  }
  const instance = root.instance(request.instance);
  if (instance === undefined) {
    return Effect.fail("Instance " + request.instance + " is not mounted in " + request.session);
  }
  if (request._tag === "MessageSchema") {
    const document = Schema.toJsonSchemaDocument(codecOf(instance.message));
    return Effect.succeed({
      schema: document.schema,
      definitions: document.definitions,
      examples: [],
    } as Schema.Json);
  }
  return Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(codecOf(instance.message));
    const messages = yield* Effect.forEach(request.messages, (message, index) =>
      Effect.mapError(
        decode(message),
        (error) => "Message " + index + " does not decode: " + error.message,
      ),
    );
    const outcomes: Array<Control.Outcome> = [];
    for (const message of messages) {
      const outcome = yield* instance.dispatch(message);
      outcomes.push(outcomeOf(outcome));
      if (outcome._tag !== "Updated") break;
    }
    return { outcomes, paused: null };
  });
};

const connect = (
  server: string,
  roots: ReadonlyMap<string, Controllable>,
  changes: PubSub.PubSub<void>,
): Effect.Effect<void, Socket.SocketError> =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(Control.socketUrl(server, "/control"));
    const writer = yield* socket.writer;
    const pull = yield* Socket.readerString(socket);
    const sendState = () =>
      writer.write(
        Control.encodeToServer({
          _tag: "State",
          sessions: Array.from(roots.keys()),
          paused: null,
          notRecording: [],
          picks: [],
        }),
      );
    yield* Stream.fromPubSub(changes).pipe(
      Stream.runForEach(() => sendState()),
      Effect.forkScoped,
    );
    yield* sendState();
    return yield* Effect.forever(
      Effect.flatMap(pull, (chunks) =>
        Effect.forEach(
          chunks,
          (chunk) => {
            const decoded = Control.decodeToPage(chunk);
            if (decoded._tag === "None") return Effect.void;
            const message = decoded.value;
            return handle(roots, message.request).pipe(
              Effect.match({
                onFailure: (error) => ({ ok: false, value: error }),
                onSuccess: (value) => ({ ok: true, value }),
              }),
              Effect.flatMap((reply) =>
                writer.write(
                  Control.encodeToServer({
                    _tag: "Reply",
                    id: message.id,
                    ok: reply.ok,
                    value: reply.value,
                  }),
                ),
              ),
            );
          },
          { discard: true },
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal));

/**
 * Provides `Controllables` for Arona message roots and keeps a `/control`
 * connection to the DevTools server.
 */
export const layer = (options: { readonly server: string }): Layer.Layer<Controllables> =>
  Layer.effect(
    Controllables,
    Effect.gen(function* () {
      const roots = new Map<string, Controllable>();
      const changes = yield* PubSub.sliding<void>(1);
      const controllables: ControllablesShape = {
        register: (root) => {
          roots.set(root.session, root);
          PubSub.publishUnsafe(changes, undefined);
          return () => {
            roots.delete(root.session);
            PubSub.publishUnsafe(changes, undefined);
          };
        },
      };
      yield* connect(options.server, roots, changes).pipe(
        Effect.retry(Schedule.exponential("200 millis")),
        Effect.repeat(Schedule.spaced("1 second")),
        Effect.forkScoped,
      );
      return controllables;
    }),
  );
