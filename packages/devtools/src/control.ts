import { type Controllable, Controllables, type ControllablesShape, Dispatched } from "@arona/core";
import * as Control from "@effect/ui-devtools/Control";
import type * as Inspector from "@effect/ui-devtools/Inspector";
import * as Watch from "@effect/ui-devtools/Watch";
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Match,
  Option,
  PubSub,
  Schedule,
  Schema,
  Stream,
} from "effect";
import * as Socket from "effect/socket/Socket";
import type * as MessageLog from "effect/ui/MessageLog";
import type { Renderer } from "effect/ui";
import { codecOf, messageSchema } from "./schema";

/** A control request could not be answered on this host. */
class ControlError extends Schema.TaggedError<ControlError, { readonly brand: unique symbol }>()(
  "ControlError",
  {
    message: Schema.String,
    code: Schema.optional(Schema.String),
    repair: Schema.optional(Schema.String),
  },
) {}

const [UpdatedOutcome, FailedOutcome, IgnoredOutcome, UnknownOutcome] = Control.Outcome.members;

const [StateMessage, ReplyMessage] = Control.ToServer.members;

const outcomeOf = (outcome: Dispatched): Control.Outcome =>
  Dispatched.$match(outcome, {
    Updated: ({ seq }) => UpdatedOutcome.make({ seq }),
    Failed: ({ seq }) => FailedOutcome.make({ seq }),
    Ignored: ({ reason }) => IgnoredOutcome.make({ reason }),
  });

type Results = NonNullable<Renderer.Recorded["queries"]>;

interface PaintedState {
  readonly instance: number;
  readonly model: unknown;
  readonly props?: unknown;
  readonly queries?: Results;
}

const resultsOf = (value: Schema.Json | undefined): Results | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const results: Record<string, unknown> = {};
  for (const [name, result] of Object.entries(value)) results[name] = result;
  return results;
};

interface ModelEntry {
  readonly path: string;
  readonly instance: number;
  readonly model: Schema.Json;
  readonly props: Schema.Json;
  readonly queries?: Schema.Json | undefined;
}

const stateAt = (
  session: Inspector.Session,
  seq: number,
): ((path: string) => Renderer.Recorded | undefined) => {
  const states = new Map<string, PaintedState>();

  const place = (entry: ModelEntry, inheritQueries: boolean): void => {
    const prior = states.get(entry.path);
    const inherited =
      inheritQueries && prior?.instance === entry.instance ? prior.queries : undefined;
    const queries = resultsOf(entry.queries) ?? inherited;
    states.set(entry.path, {
      instance: entry.instance,
      model: entry.model,
      props: entry.props,
      ...(queries === undefined ? {} : { queries }),
    });
  };

  const applyEntry = Match.type<MessageLog.WireEntry>().pipe(
    Match.tags({
      Waiting: (entry) => {
        place(entry, false);
      },
      Mounted: (entry) => {
        place(entry, false);
      },
      Update: (entry) => {
        place(entry, true);
      },
      PropsChanged: (entry) => {
        const prior = states.get(entry.path);
        if (prior !== undefined && prior.instance === entry.instance) {
          states.set(entry.path, { ...prior, props: entry.props });
        }
      },
      QueryChanged: (entry) => {
        const prior = states.get(entry.path);
        if (prior === undefined || prior.instance !== entry.instance) return;
        states.set(entry.path, {
          ...prior,
          queries: { ...prior.queries, [entry.name]: entry.result },
        });
      },
      Unmounted: (entry) => {
        if (states.get(entry.path)?.instance === entry.instance) states.delete(entry.path);
      },
    }),
    Match.orElse(() => {}),
  );

  for (const entry of session.entries()) {
    if (entry.seq > seq) break;
    if ("excluded" in entry && entry.excluded === true) continue;
    applyEntry(entry);
  }

  return (path) => {
    const found = states.get(path);
    if (found === undefined) return undefined;
    return {
      model: found.model,
      ...(found.props === undefined ? {} : { props: found.props }),
      ...(found.queries === undefined ? {} : { queries: found.queries }),
    };
  };
};

interface PausedState {
  readonly session: string;
  readonly seq: number;
  readonly painted: Renderer.Painted;
}

interface ControlState {
  readonly server: string;
  readonly roots: ReadonlyMap<string, Controllable>;
  readonly watch: Watch.Watch;
  readonly changes: PubSub.PubSub<void>;
  readonly paused: () => PausedState | undefined;
  readonly setPaused: (value: PausedState | undefined) => void;
}

const notify = (state: ControlState): void => {
  PubSub.publishUnsafe(state.changes, undefined);
};

const paintedJson = (painted: Renderer.Painted) => ({
  fellBack: [...painted.fellBack],
  fallbacks: [...painted.fallbacks],
  skipped: [...painted.skipped],
});

const handle = (
  state: ControlState,
  request: Control.Request,
): Effect.Effect<Schema.Json, ControlError> => {
  const fail = (message: string) => Effect.fail(new ControlError({ message }));

  const instanceOf = (session: string, instance: number) => {
    const root = state.roots.get(session);
    if (root === undefined) return undefined;
    return { root, instance: root.instance(instance) };
  };

  return Match.value(request).pipe(
    Match.tagsExhaustive({
      Show: (request) =>
        Effect.gen(function* () {
          const root = state.roots.get(request.session);
          if (root === undefined) {
            return yield* fail("Session " + request.session + " has no root on this host.");
          }
          if (root.paint === undefined) {
            return yield* fail("This host cannot paint a historical state.");
          }
          const session = state.watch.inspector
            .sessions()
            .find((known) => known.id === request.session);
          if (session === undefined)
            return yield* fail("Session " + request.session + " is unknown.");
          if (!session.entries().some((entry) => entry.seq === request.seq)) {
            return yield* fail(
              "#" + request.seq + " is not among the entries this host keeps to paint from.",
            );
          }

          const previous = state.paused();
          if (previous !== undefined && previous.session !== request.session) {
            state.roots.get(previous.session)?.resume?.();
          }
          root.pause?.();
          const painted = yield* root.paint(stateAt(session, request.seq)).pipe(
            Effect.mapError((error) => new ControlError({ message: error.message })),
            Effect.tapError(() => Effect.sync(() => root.resume?.())),
            Effect.catchCause((cause) => fail(String(cause))),
          );
          state.setPaused({ session: request.session, seq: request.seq, painted });
          notify(state);
          return paintedJson(painted);
        }),
      Resume: (request) =>
        Effect.gen(function* () {
          const previous = state.paused();
          const session = request.session ?? previous?.session;
          if (previous !== undefined && previous.session !== session) {
            state.roots.get(previous.session)?.resume?.();
          }
          if (session === undefined) {
            for (const each of state.roots.values()) each.resume?.();
          } else {
            const root = state.roots.get(session);
            if (root === undefined) {
              return yield* fail("Session " + session + " has no root on this host.");
            }
            root.resume?.();
          }
          state.setPaused(undefined);
          notify(state);
          return null;
        }),
      SetRecording: () =>
        fail("Recording rules are applied by the app's MessageLog, not by this host."),
      Find: () => fail("Find needs a document; this host renders to a chat platform."),
      MessageSchema: (request) =>
        Effect.gen(function* () {
          const found = instanceOf(request.session, request.instance);
          if (found === undefined) {
            return yield* fail("Session " + request.session + " has no root on this host.");
          }
          if (found.instance === undefined) {
            return yield* fail(
              "Instance " + request.instance + " is not mounted in " + request.session,
            );
          }
          const value = yield* messageSchema(found.instance.message, request.tag).pipe(
            Effect.mapError((message) => new ControlError({ message })),
          );
          return yield* Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
            Effect.mapError((error) => new ControlError({ message: error.message })),
          );
        }),
      Dispatch: (request) =>
        Effect.gen(function* () {
          const found = instanceOf(request.session, request.instance);
          if (found === undefined) {
            return yield* fail("Session " + request.session + " has no root on this host.");
          }
          if (found.instance === undefined) {
            return yield* fail(
              "Instance " + request.instance + " is not mounted in " + request.session,
            );
          }
          const decode = Schema.decodeUnknownEffect(codecOf(found.instance.message));
          const messages = yield* Effect.forEach(request.messages, (message, index) =>
            Effect.mapError(
              decode(message),
              (error) =>
                new ControlError({
                  message: "Message " + index + " does not decode: " + error.message,
                }),
            ),
          );
          const deadline = (yield* Clock.currentTimeMillis) + request.within;
          const outcomes: Array<Control.Outcome> = [];
          for (const message of messages) {
            const left = deadline - (yield* Clock.currentTimeMillis);
            if (left <= 0) break;
            const outcome = yield* found.instance.dispatch(message).pipe(
              Effect.map(outcomeOf),
              Effect.timeoutOrElse({
                duration: Duration.millis(left),
                orElse: () => Effect.succeed(UnknownOutcome.make({})),
              }),
            );
            outcomes.push(outcome);
            if (!Schema.is(UpdatedOutcome)(outcome)) break;
          }
          const paused = state.paused();
          return {
            outcomes,
            paused: paused?.session === request.session ? paused.seq : null,
          };
        }),
    }),
  );
};

const connect = (state: ControlState): Effect.Effect<void, Socket.SocketError> =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(Control.socketUrl(state.server, "/control"));
    const writer = yield* socket.writer;
    const pull = yield* Socket.readerString(socket);
    const sendState = () => {
      const paused = state.paused();
      return writer.write(
        Control.encodeToServer(
          StateMessage.make({
            sessions: Array.from(state.roots.keys()),
            paused:
              paused === undefined
                ? null
                : {
                    session: paused.session,
                    seq: paused.seq,
                    ...paintedJson(paused.painted),
                  },
            notRecording: [],
            picks: [],
          }),
        ),
      );
    };
    yield* Stream.fromPubSub(state.changes).pipe(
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
            if (Option.isNone(decoded)) return Effect.void;
            const message = decoded.value;
            return handle(state, message.request).pipe(
              Effect.match({
                onFailure: (error) => ({ ok: false, value: error.message }),
                onSuccess: (value) => ({ ok: true, value }),
              }),
              Effect.flatMap((reply) =>
                writer.write(
                  Control.encodeToServer(ReplyMessage.make({ id: message.id, ...reply })),
                ),
              ),
            );
          },
          { discard: true },
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal));

export interface Options {
  readonly server?: string | undefined;
  readonly size?: number | undefined;
}

/**
 * Provides `Controllables` for Arona message roots and keeps a `/control`
 * connection to the DevTools server.
 */
export const layer = (options: Options = {}): Layer.Layer<never> =>
  Layer.effect(
    Controllables,
    Effect.gen(function* () {
      const server = options.server ?? Control.serverUrl();
      const roots = new Map<string, Controllable>();
      let paused: PausedState | undefined;
      const changes = yield* PubSub.sliding<void>(1);
      const watch = yield* Watch.make({
        server,
        ...(options.size === undefined ? {} : { size: options.size }),
      });
      const state: ControlState = {
        server,
        roots,
        watch,
        changes,
        paused: () => paused,
        setPaused: (value) => {
          paused = value;
        },
      };
      const controllables: ControllablesShape = {
        enabled: true,
        register: (root) => {
          roots.set(root.session, root);
          notify(state);
          return () => {
            if (roots.get(root.session) !== root) return;
            roots.delete(root.session);
            if (paused?.session === root.session) paused = undefined;
            notify(state);
          };
        },
      };
      yield* connect(state).pipe(
        Effect.retry(
          Schedule.min([Schedule.exponential("200 millis"), Schedule.spaced("5 seconds")]),
        ),
        Effect.forkScoped,
      );
      return controllables;
    }),
  );
