import * as Control from "@effect/ui-devtools/Control";
import * as Inspector from "@effect/ui-devtools/Inspector";
import * as Presentation from "@effect/ui-devtools/Presentation";
import * as Watch from "@effect/ui-devtools/Watch";
import { OpenTui, OpenTuiCommand, OpenTuiHost, OpenTuiSubscription } from "@effect/ui-opentui";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Effect, Match, Option, Predicate, Schema, Stream } from "effect";
import type * as MessageLog from "effect/ui/MessageLog";

const [ShowRequest, ResumeRequest, , MessageSchemaRequest, DispatchRequest] =
  Control.Request.members;

const WatchSchema = Schema.declare(
  (value: unknown): value is Watch.Watch =>
    Predicate.hasProperty(value, "inspector") && Predicate.hasProperty(value, "changes"),
);

const TuiProps = Schema.Struct({
  watch: WatchSchema,
  server: Schema.String,
});

const DispatchExample = Schema.Struct({
  tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.Json),
  invalid: Schema.optionalKey(Schema.String),
  redacted: Schema.optionalKey(Schema.Boolean),
});

type DispatchExample = typeof DispatchExample.Type;

const MessageSchemaResult = Schema.Struct({
  schema: Schema.Json,
  definitions: Schema.Record(Schema.String, Schema.Json),
  examples: Schema.Array(DispatchExample),
});

const TuiModel = Schema.Struct({
  session: Schema.NullOr(Schema.String),
  selected: Schema.NullOr(Schema.Int),
  filter: Schema.Literals(["messages", "commands", "all"]),
  revision: Schema.Int,
  follow: Schema.Boolean,
  paused: Schema.Boolean,
  dispatching: Schema.Boolean,
  draft: Schema.String,
  dispatchInstance: Schema.NullOr(Schema.Int),
  dispatchTag: Schema.NullOr(Schema.String),
  dispatchExamples: Schema.Array(DispatchExample),
  dispatchExample: Schema.Int,
  status: Schema.NullOr(Schema.String),
});

type TuiModel = typeof TuiModel.Type;

export const TuiMessage = UiSchema.TaggedEnum({
  ReceivedFrames: {},
  Moved: { delta: Schema.Int },
  ToggledPause: {},
  ToggledFilter: {},
  Followed: {},
  Cleared: {},
  OpenedDispatch: {},
  SchemaLoaded: { examples: Schema.Array(DispatchExample) },
  SchemaFailed: { status: Schema.String },
  PickedExample: { delta: Schema.Int },
  UpdatedDraft: { value: Schema.String },
  CancelledDispatch: {},
  SentDispatch: {},
  Dispatched: { status: Schema.String },
  DispatchFailed: { status: Schema.String },
  PauseSynced: { status: Schema.String },
  PauseFailed: { status: Schema.String },
  Quit: {},
});

type TuiMessage = typeof TuiMessage.Type;

const nextFilter = (filter: TuiModel["filter"]): TuiModel["filter"] =>
  filter === "messages" ? "commands" : filter === "commands" ? "all" : "messages";

const sessionOf = (watch: Watch.Watch, model: TuiModel): Inspector.Session | undefined =>
  model.session === null
    ? undefined
    : watch.inspector.sessions().find((session) => session.id === model.session);

const rowsOf = (
  session: Inspector.Session,
  filter: TuiModel["filter"],
): ReadonlyArray<Presentation.Entry> =>
  session
    .entries()
    .filter((entry) => Presentation.matches(entry, filter))
    .reverse();

const styleOf = (tone: Presentation.Tone | undefined) =>
  tone === "bad" ? { fg: "#f87171" } : tone === "open" ? { fg: "#fbbf24" } : {};

class RpcError extends Schema.TaggedError<
  RpcError,
  { readonly message: string; readonly cause: Schema.Defect }
>()("RpcError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const RpcEnvelope = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.String),
});

const DispatchResult = Schema.Struct({
  outcomes: Schema.Array(Control.Outcome),
  paused: Schema.NullOr(Schema.Int),
});

const messageOf = (entry: Presentation.Entry): Schema.Json | undefined =>
  Match.value(entry).pipe(
    Match.tags({
      Update: (entry) => entry.message,
      Failed: (entry) => entry.update?.message,
    }),
    Match.orElse(() => undefined),
  );

const isOutside = (value: MessageLog.WireEntry | Inspector.Outside): value is Inspector.Outside =>
  Match.value(value).pipe(
    Match.tags({ Outside: () => true }),
    Match.orElse(() => false),
  );

const rpc = (server: string, request: Control.Request): Effect.Effect<Schema.Json, RpcError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(server + "/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        }),
      catch: (cause) =>
        new RpcError({
          message: "Could not reach " + server,
          cause,
        }),
    });
    const json = yield* Effect.tryPromise({
      try: () => response.json() as Promise<unknown>,
      catch: (cause) => new RpcError({ message: "Invalid DevTools response", cause }),
    });
    const envelope = Schema.decodeUnknownOption(RpcEnvelope)(json);
    if (Option.isNone(envelope)) {
      return yield* new RpcError({
        message: "Unexpected response",
        cause: new Error("Invalid DevTools envelope"),
      });
    }
    if (!envelope.value.ok) {
      return yield* new RpcError({
        message: envelope.value.error ?? "Request failed",
        cause: new Error(envelope.value.error ?? "Request failed"),
      });
    }
    return envelope.value.value ?? null;
  });

const RpcDispatch = Command.make(
  "arona-devtools/RpcDispatch",
  {
    args: {
      server: Schema.String,
      session: Schema.String,
      instance: Schema.Int,
      message: Schema.Json,
    },
  },
  ({ server, session, instance, message }): Effect.Effect<TuiMessage> =>
    rpc(
      server,
      DispatchRequest.make({
        session,
        instance,
        messages: [message],
        within: 1_000,
      }),
    ).pipe(
      Effect.flatMap((value): Effect.Effect<TuiMessage> => {
        const result = Schema.decodeUnknownOption(DispatchResult)(value);
        if (Option.isNone(result)) {
          return Effect.succeed(
            TuiMessage.DispatchFailed({
              status: "Unexpected dispatch result",
            }),
          );
        }
        const outcome = result.value.outcomes[0];
        const status =
          outcome === undefined
            ? "No outcome"
            : Match.value(outcome).pipe(
                Match.tagsExhaustive({
                  Updated: ({ seq }) => "Updated #" + seq,
                  Failed: ({ seq }) => "Failed #" + seq,
                  Ignored: ({ reason }) => "Ignored: " + reason,
                  Unknown: () => "Unknown",
                }),
              );
        return Effect.succeed(TuiMessage.Dispatched({ status }));
      }),
      Effect.match({
        onFailure: (error: RpcError) => TuiMessage.DispatchFailed({ status: error.message }),
        onSuccess: (value) => value,
      }),
    ),
);

const usableExamples = (examples: ReadonlyArray<DispatchExample>): ReadonlyArray<number> =>
  examples.flatMap((example, index) => (example.message === undefined ? [] : [index]));

const exampleStatus = (example: DispatchExample | undefined, at: number, total: number): string => {
  if (example === undefined) return "No schema example";
  return (
    (example.tag ?? "message") +
    " · " +
    (example.redacted === true ? "redacted, edit before send" : "schema example") +
    " · " +
    (at + 1) +
    "/" +
    total
  );
};

const RpcSchema = Command.make(
  "arona-devtools/RpcSchema",
  {
    args: {
      server: Schema.String,
      session: Schema.String,
      instance: Schema.Int,
    },
  },
  ({ server, session, instance }): Effect.Effect<TuiMessage> =>
    rpc(server, MessageSchemaRequest.make({ session, instance })).pipe(
      Effect.flatMap((value): Effect.Effect<TuiMessage> => {
        const result = Schema.decodeUnknownOption(MessageSchemaResult)(value);
        if (Option.isNone(result)) {
          return Effect.succeed(TuiMessage.SchemaFailed({ status: "Unexpected schema result" }));
        }
        return Effect.succeed(TuiMessage.SchemaLoaded({ examples: result.value.examples }));
      }),
      Effect.match({
        onFailure: (error: RpcError) => TuiMessage.SchemaFailed({ status: error.message }),
        onSuccess: (value) => value,
      }),
    ),
);

const RpcShow = Command.make(
  "arona-devtools/RpcShow",
  {
    args: {
      server: Schema.String,
      session: Schema.String,
      seq: Schema.Int,
    },
  },
  ({ server, session, seq }): Effect.Effect<TuiMessage> =>
    rpc(server, ShowRequest.make({ session, seq })).pipe(
      Effect.map(() => TuiMessage.PauseSynced({ status: "Paused at #" + seq })),
      Effect.match({
        onFailure: (error: RpcError) => TuiMessage.PauseFailed({ status: error.message }),
        onSuccess: (value) => value,
      }),
    ),
);

const RpcResume = Command.make(
  "arona-devtools/RpcResume",
  {
    args: {
      server: Schema.String,
      session: Schema.String,
    },
  },
  ({ server, session }): Effect.Effect<TuiMessage> =>
    rpc(server, ResumeRequest.make({ session })).pipe(
      Effect.map(() => TuiMessage.PauseSynced({ status: "Following" })),
      Effect.match({
        onFailure: (error: RpcError) => TuiMessage.PauseFailed({ status: error.message }),
        onSuccess: (value) => value,
      }),
    ),
);

const detailOf = (
  session: Inspector.Session,
  entry: Presentation.Entry,
): { readonly summary: string; readonly body: string } => {
  const previous = session.previous(entry.seq);
  const model = "model" in entry ? entry.model : undefined;
  if (model === undefined) {
    return {
      summary: Presentation.summaryOf(entry),
      body: JSON.stringify(entry, null, 2).slice(0, 2_000),
    };
  }
  const changes = previous?.model === undefined ? [] : Inspector.diff(previous.model, model);
  const summary =
    previous?.model === undefined
      ? "state"
      : changes.length === 0
        ? "no change"
        : Presentation.statusOf(changes) +
          " · " +
          changes
            .map((change) => change.path.join("."))
            .slice(0, 6)
            .join(", ");
  return {
    summary,
    body: JSON.stringify(model, null, 2).slice(0, 2_000),
  };
};

export const Tui = OpenTui.component({
  name: "AronaDevTools",
  props: TuiProps,
  model: TuiModel,
  message: TuiMessage,
}).make({
  init: ($) => ({
    session: $.props.watch.inspector.sessions().at(-1)?.id ?? null,
    selected: null,
    filter: "messages",
    revision: 0,
    follow: true,
    paused: false,
    dispatching: false,
    draft: "",
    dispatchInstance: null,
    dispatchTag: null,
    dispatchExamples: [],
    dispatchExample: -1,
    status: null,
  }),
  update: {
    ReceivedFrames: ($) => {
      const sessions = $.props.watch.inspector.sessions();
      const session =
        $.model.session !== null && sessions.some((known) => known.id === $.model.session)
          ? $.model.session
          : (sessions.at(-1)?.id ?? null);
      return $.evolve({
        revision: (revision) => revision + 1,
        session,
      });
    },
    Moved: ($, { delta }) => {
      const session = sessionOf($.props.watch, $.model);
      if (session === undefined) return $.model;
      const rows = rowsOf(session, $.model.filter);
      if (rows.length === 0) return $.model;
      const current =
        $.model.selected === null ? -1 : rows.findIndex((entry) => entry.seq === $.model.selected);
      const next = Math.max(0, Math.min(rows.length - 1, current + delta));
      const seq = rows[next]?.seq ?? null;
      const moved = $.evolve({ selected: seq, follow: false });
      if (!$.model.paused || seq === null || $.model.session === null) {
        return moved;
      }
      return moved.run(
        RpcShow.make({
          server: $.props.server,
          session: $.model.session,
          seq,
        }),
      );
    },
    ToggledPause: ($) => {
      if ($.model.paused) {
        const resumed = $.evolve({
          paused: false,
          follow: true,
          selected: null,
          status: "Following",
        });
        return $.model.session === null
          ? resumed
          : resumed.run(
              RpcResume.make({
                server: $.props.server,
                session: $.model.session,
              }),
            );
      }
      const session = sessionOf($.props.watch, $.model);
      const rows = session === undefined ? [] : rowsOf(session, $.model.filter);
      const seq = $.model.selected ?? rows[0]?.seq ?? null;
      if (session === undefined || seq === null) {
        return $.evolve({ status: "No entries to pause" });
      }
      return $.evolve({
        paused: true,
        follow: false,
        selected: seq,
        status: "Pausing…",
      }).run(
        RpcShow.make({
          server: $.props.server,
          session: session.id,
          seq,
        }),
      );
    },
    ToggledFilter: ($) => {
      const filtered = $.evolve({
        filter: nextFilter($.model.filter),
        selected: null,
        follow: true,
        paused: false,
      });
      return $.model.paused && $.model.session !== null
        ? filtered.run(
            RpcResume.make({
              server: $.props.server,
              session: $.model.session,
            }),
          )
        : filtered;
    },
    Followed: ($) => {
      const followed = $.evolve({
        selected: null,
        follow: true,
        paused: false,
      });
      return $.model.paused && $.model.session !== null
        ? followed.run(
            RpcResume.make({
              server: $.props.server,
              session: $.model.session,
            }),
          )
        : followed;
    },
    Cleared: ($) => {
      sessionOf($.props.watch, $.model)?.clear();
      const cleared = $.evolve({
        revision: (revision) => revision + 1,
        selected: null,
        paused: false,
      });
      return $.model.paused && $.model.session !== null
        ? cleared.run(
            RpcResume.make({
              server: $.props.server,
              session: $.model.session,
            }),
          )
        : cleared;
    },
    OpenedDispatch: ($) => {
      const session = sessionOf($.props.watch, $.model);
      if (session === undefined) {
        return $.evolve({ status: "No session" });
      }
      const rows = rowsOf(session, $.model.filter);
      const selected = $.model.selected === null ? undefined : session.resolve($.model.selected);
      const chosen =
        selected !== undefined && !isOutside(selected) && messageOf(selected) !== undefined
          ? selected
          : rows.find((entry) => messageOf(entry) !== undefined);
      if (chosen === undefined) {
        return $.evolve({ status: "Select an update to dispatch" });
      }
      const message = messageOf(chosen);
      const instance = Presentation.instanceOf(chosen);
      if (message === undefined || instance === undefined) {
        return $.evolve({ status: "Select an update to dispatch" });
      }
      const opened = $.evolve({
        dispatching: true,
        draft: JSON.stringify(message),
        dispatchInstance: instance,
        dispatchTag: Presentation.tagOf(message) ?? null,
        dispatchExamples: [],
        dispatchExample: -1,
        status: "Loading schema…",
      });
      return $.model.session === null
        ? opened
        : opened.run(
            RpcSchema.make({
              server: $.props.server,
              session: $.model.session,
              instance,
            }),
          );
    },
    SchemaLoaded: ($, { examples }) => {
      const usable = usableExamples(examples);
      const preferred =
        $.model.dispatchTag === null
          ? undefined
          : usable.find((index) => examples[index]?.tag === $.model.dispatchTag);
      const first = preferred ?? usable[0];
      const example = first === undefined ? undefined : examples[first];
      if (example === undefined) {
        const invalid = examples.find((candidate) => candidate.invalid !== undefined)?.invalid;
        return $.evolve({
          dispatchExamples: examples,
          dispatchExample: -1,
          status: invalid ?? "No schema example; edit the draft",
        });
      }
      return $.evolve({
        dispatchExamples: examples,
        dispatchExample: first!,
        draft: JSON.stringify(example.message),
        status: exampleStatus(example, usable.indexOf(first!), usable.length),
      });
    },
    SchemaFailed: ($, { status }) => $.evolve({ status }),
    PickedExample: ($, { delta }) => {
      const usable = usableExamples($.model.dispatchExamples);
      if (usable.length === 0) return $.model;
      const at = usable.indexOf($.model.dispatchExample);
      const next =
        at === -1
          ? usable[delta >= 0 ? 0 : usable.length - 1]!
          : usable[(at + delta + usable.length) % usable.length]!;
      const example = $.model.dispatchExamples[next]!;
      return $.evolve({
        dispatchExample: next,
        draft: JSON.stringify(example.message),
        status: exampleStatus(example, usable.indexOf(next), usable.length),
      });
    },
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    CancelledDispatch: ($) =>
      $.evolve({
        dispatching: false,
        draft: "",
        dispatchTag: null,
        dispatchExamples: [],
        dispatchExample: -1,
        status: null,
      }),
    SentDispatch: ($) => {
      const session = $.model.session;
      const instance = $.model.dispatchInstance;
      if (session === null || instance === null) {
        return $.evolve({
          dispatching: false,
          status: "No instance selected",
        });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse($.model.draft);
      } catch {
        return $.evolve({ dispatching: false, status: "Invalid JSON" });
      }
      const message = Schema.decodeUnknownOption(Schema.Json)(parsed);
      if (Option.isNone(message)) {
        return $.evolve({ dispatching: false, status: "Message must be JSON" });
      }
      return $.evolve({
        dispatching: false,
        dispatchTag: null,
        dispatchExamples: [],
        dispatchExample: -1,
        status: "Dispatching…",
      }).run(
        RpcDispatch.make({
          server: $.props.server,
          session,
          instance,
          message: message.value,
        }),
      );
    },
    Dispatched: ($, { status }) => $.evolve({ status }),
    DispatchFailed: ($, { status }) => $.evolve({ status }),
    PauseSynced: ($, { status }) => $.evolve({ status }),
    PauseFailed: ($, { status }) => $.evolve({ status }),
    Quit: ($) => $.run(OpenTuiCommand.quit()),
  },
  subscriptions: ({ props }) => [
    Subscription.make(
      "arona-devtools/frames",
      props.watch.changes.pipe(Stream.map(() => TuiMessage.ReceivedFrames())),
    ),
    OpenTuiSubscription.shortcuts([
      { key: "up", message: TuiMessage.Moved({ delta: -1 }) },
      { key: "k", message: TuiMessage.Moved({ delta: -1 }) },
      { key: "down", message: TuiMessage.Moved({ delta: 1 }) },
      { key: "j", message: TuiMessage.Moved({ delta: 1 }) },
      { key: "p", message: TuiMessage.ToggledPause() },
      { key: "d", message: TuiMessage.OpenedDispatch() },
      { key: "[", message: TuiMessage.PickedExample({ delta: -1 }) },
      { key: "]", message: TuiMessage.PickedExample({ delta: 1 }) },
      { key: "ctrl+p", message: TuiMessage.PickedExample({ delta: -1 }), whileTyping: true },
      { key: "ctrl+n", message: TuiMessage.PickedExample({ delta: 1 }), whileTyping: true },
      { key: "escape", message: TuiMessage.CancelledDispatch(), whileTyping: true },
      { key: "f", message: TuiMessage.ToggledFilter() },
      { key: "g", message: TuiMessage.Followed() },
      { key: "c", message: TuiMessage.Cleared() },
      { key: "q", message: TuiMessage.Quit() },
    ]),
  ],
  view: (h, model) => {
    const watch = h.props.watch;
    const session = sessionOf(watch, model);
    if (session === undefined) {
      return h.box
        .style({
          border: true,
          flexDirection: "column",
          flexGrow: 1,
          padding: 1,
        })
        .title("Arona DevTools")
        .children(
          h.text("No sessions yet."),
          h.text.style({ fg: "#9ca3af" }).children("Start `arona-devtools dev` to inspect a bot."),
          h.text.style({ fg: "#9ca3af" }).children("q quit"),
        );
    }
    const rows = rowsOf(session, model.filter);
    const selected = model.selected === null ? undefined : session.resolve(model.selected);
    const entry = selected === undefined || isOutside(selected) ? undefined : selected;
    const shown = entry === undefined ? undefined : { entry, detail: detailOf(session, entry) };
    return h.box
      .style({
        border: true,
        flexDirection: "column",
        flexGrow: 1,
        padding: 1,
        gap: 1,
      })
      .title("Arona DevTools")
      .children(
        h.text
          .style({ fg: "#9ca3af" })
          .children(
            (session.app ?? "app") +
              " · " +
              rows.length +
              " entries · " +
              model.filter +
              " · " +
              (model.paused ? "paused at #" + model.selected : "following") +
              (model.status === null ? "" : " · " + model.status),
          ),
        h.scrollbox
          .style({
            border: true,
            flexDirection: "column",
            flexGrow: 1,
          })
          .children(
            ...rows.map((entry) => {
              const label = Presentation.rowOf(session, entry);
              const marker = entry.seq === model.selected ? ">" : " ";
              return h.text
                .style(styleOf(label.tone))
                .children(
                  marker +
                    " #" +
                    entry.seq +
                    " " +
                    label.text +
                    (label.detail === undefined ? "" : " · " + label.detail),
                );
            }),
          ),
        model.dispatching
          ? h.box
              .style({
                border: true,
                flexDirection: "column",
                height: 11,
                padding: 1,
                gap: 1,
              })
              .title("Dispatch")
              .children(
                h.scrollbox.style({ flexDirection: "column", height: 5 }).children(
                  ...(model.dispatchExamples.length === 0
                    ? [
                        h.text
                          .style({ fg: "#9ca3af" })
                          .children("No schema examples; edit the draft."),
                      ]
                    : model.dispatchExamples.map((example, index) => {
                        const usable = example.message !== undefined;
                        const marker = index === model.dispatchExample ? ">" : " ";
                        const label =
                          (example.tag ?? "message") +
                          (example.redacted === true ? " · redacted" : "") +
                          (usable ? "" : " · " + (example.invalid ?? "no example"));
                        return h.text
                          .style(
                            marker === ">" ? { fg: "#fbbf24" } : usable ? {} : { fg: "#6b7280" },
                          )
                          .children(marker + " " + label);
                      })),
                ),
                h.input
                  .style({ width: 96 })
                  .value(model.draft)
                  .focused(true)
                  .on("input", ({ value }) => TuiMessage.UpdatedDraft({ value }))
                  .on("enter", TuiMessage.SentDispatch()),
                h.text
                  .style({ fg: "#9ca3af" })
                  .children("ctrl+n/ctrl+p example · enter send · esc cancel"),
              )
          : false,
        shown === undefined
          ? selected === undefined
            ? false
            : h.text.style({ fg: "#9ca3af" }).children("#" + selected.seq + " · outside the buffer")
          : h.box
              .style({
                border: true,
                flexDirection: "column",
                height: 12,
                padding: 1,
              })
              .children(
                h.text
                  .style({ fg: "#9ca3af" })
                  .children(
                    "#" +
                      shown.entry.seq +
                      " " +
                      Presentation.labelOf(shown.entry).text +
                      " · " +
                      shown.detail.summary,
                  ),
                h.text(shown.detail.body),
              ),
        h.text
          .style({ fg: "#9ca3af" })
          .children(
            "↑↓ select · p pause · d dispatch · ctrl+n/p example · f filter · c clear · g follow · q quit",
          ),
      );
  },
});

export interface RunOptions {
  readonly server: string;
  readonly size?: number | undefined;
}

/** Runs the terminal view against a DevTools server. */
export const runTui = (options: RunOptions): Effect.Effect<void> =>
  Effect.scoped(
    Effect.gen(function* () {
      const watch = yield* Watch.make({
        server: options.server,
        size: options.size,
      });
      yield* OpenTuiHost.run(Tui, { watch, server: options.server });
    }),
  );
