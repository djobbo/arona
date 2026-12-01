import type * as Inspector from "@effect/ui-devtools/Inspector";
import * as Presentation from "@effect/ui-devtools/Presentation";
import * as Watch from "@effect/ui-devtools/Watch";
import { OpenTui, OpenTuiCommand, OpenTuiHost, OpenTuiSubscription } from "@effect/ui-opentui";
import { Subscription, UiSchema } from "effect/ui";
import { Effect, Predicate, Schema, Stream } from "effect";

const WatchSchema = Schema.declare(
  (value: unknown): value is Watch.Watch =>
    Predicate.hasProperty(value, "inspector") && Predicate.hasProperty(value, "changes"),
);

const TuiProps = Schema.Struct({ watch: WatchSchema });

const TuiModel = Schema.Struct({
  session: Schema.NullOr(Schema.String),
  selected: Schema.NullOr(Schema.Int),
  filter: Schema.Literals(["messages", "commands", "all"]),
  revision: Schema.Int,
  follow: Schema.Boolean,
});

type TuiModel = typeof TuiModel.Type;

const TuiMessage = UiSchema.TaggedEnum({
  ReceivedFrames: {},
  Moved: { delta: Schema.Int },
  ToggledFilter: {},
  Followed: {},
  Cleared: {},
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
      return $.evolve({
        selected: rows[next]?.seq ?? null,
        follow: false,
      });
    },
    ToggledFilter: ($) =>
      $.evolve({
        filter: nextFilter($.model.filter),
        selected: null,
        follow: true,
      }),
    Followed: ($) => $.evolve({ selected: null, follow: true }),
    Cleared: ($) => {
      sessionOf($.props.watch, $.model)?.clear();
      return $.evolve({
        revision: (revision) => revision + 1,
        selected: null,
      });
    },
    Quit: ($) => $.run(OpenTuiCommand.quit()),
  },
  subscriptions: ({ props }) => [
    Subscription.make(
      "arona-devtools/frames",
      props.watch.changes.pipe(Stream.map(() => TuiMessage.ReceivedFrames())),
    ),
    OpenTuiSubscription.shortcuts([
      { key: "up", message: TuiMessage.Moved({ delta: -1 }), whileTyping: true },
      { key: "k", message: TuiMessage.Moved({ delta: -1 }), whileTyping: true },
      { key: "down", message: TuiMessage.Moved({ delta: 1 }), whileTyping: true },
      { key: "j", message: TuiMessage.Moved({ delta: 1 }), whileTyping: true },
      { key: "f", message: TuiMessage.ToggledFilter(), whileTyping: true },
      { key: "g", message: TuiMessage.Followed(), whileTyping: true },
      { key: "c", message: TuiMessage.Cleared(), whileTyping: true },
      { key: "q", message: TuiMessage.Quit(), whileTyping: true },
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
          h.text
            .style({ fg: "#9ca3af" })
            .children("Start `arona dev` with ARONA_DEVTOOLS_URL set."),
          h.text.style({ fg: "#9ca3af" }).children("q quit"),
        );
    }
    const rows = rowsOf(session, model.filter);
    const selected = model.selected === null ? undefined : session.resolve(model.selected);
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
              (model.follow ? "following" : "paused"),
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
        selected === undefined
          ? h.text
              .style({ fg: "#9ca3af" })
              .children("↑↓ select · f filter · c clear · g follow · q quit")
          : h.box
              .style({
                border: true,
                flexDirection: "column",
                height: 10,
                padding: 1,
              })
              .children(
                h.text.style({ fg: "#9ca3af" }).children("#" + selected.seq + " " + selected._tag),
                h.text(JSON.stringify(selected, null, 2).slice(0, 2_000)),
              ),
      );
  },
});

export interface RunOptions {
  readonly server: string;
  readonly size?: number | undefined;
}

/** Runs the read-only terminal view against a DevTools server. */
export const runTui = (options: RunOptions): Effect.Effect<void> =>
  Effect.scoped(
    Effect.gen(function* () {
      const watch = yield* Watch.make({
        server: options.server,
        size: options.size,
      });
      yield* OpenTuiHost.run(Tui, { watch });
    }),
  );
