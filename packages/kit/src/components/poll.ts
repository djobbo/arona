import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * A single-choice poll with live results and a close control.
 *
 * The model carries the labels and the counts, so a painted copy of a message
 * shows the same result table without the original props. Votes are counted
 * once per reader; a closed poll ignores further votes.
 */

export const PollOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export type PollOption = typeof PollOption.Type;

export const Props = Schema.Struct({
  question: Schema.String,
  options: Schema.Array(PollOption),
  /** Starts the poll closed, for a message restored after the deadline. */
  closed: Schema.optional(Schema.Boolean),
});

export type Props = typeof Props.Type;

export const Result = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  votes: Schema.Finite,
});

export type Result = typeof Result.Type;

export const Model = Schema.Struct({
  results: Schema.Array(Result),
  votedOptionId: Schema.NullOr(Schema.String),
  closed: Schema.Boolean,
  totalVotes: Schema.Finite,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Voted: { optionId: Schema.String },
  Closed: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Voted: { optionId: Schema.String },
  Closed: {},
});

export type Event = typeof Event.Type;

/** Builds a poll with zero votes. Duplicate option ids are collapsed. */
export const init = (props: Props): Model => {
  const seen = new Set<string>();
  const results: Array<Result> = [];
  for (const option of props.options) {
    if (seen.has(option.id)) continue;
    seen.add(option.id);
    results.push({ id: option.id, label: option.label, votes: 0 });
  }
  return {
    results,
    votedOptionId: null,
    closed: props.closed === true,
    totalVotes: 0,
  };
};

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message): Decision<Model, Event> =>
  Message.match(message, {
    Voted: ({ optionId }) => {
      if (model.closed || model.votedOptionId !== null) return decide<Model, Event>(model);
      const index = model.results.findIndex((result) => result.id === optionId);
      if (index < 0) return decide<Model, Event>(model);
      const results = model.results.map((result, at) =>
        at === index ? { ...result, votes: result.votes + 1 } : result,
      );
      return decide<Model, Event>(
        {
          ...model,
          results,
          votedOptionId: optionId,
          totalVotes: model.totalVotes + 1,
        },
        [Event.Voted({ optionId })],
      );
    },
    Closed: () =>
      model.closed
        ? decide<Model, Event>(model)
        : decide<Model, Event>({ ...model, closed: true }, [Event.Closed()]),
  });

/** Whether the reader may still vote. */
export const canVote = (model: Model): boolean => !model.closed && model.votedOptionId === null;

/**
 * The share of votes one option holds, as a whole percentage.
 *
 * A poll with no votes reports zero rather than failing on a division, and
 * rounding cannot produce a negative share.
 */
export const percentage = (votes: number, totalVotes: number): number => {
  if (totalVotes <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((votes / totalVotes) * 100)));
};

/** The visible result line for one option. */
export const resultLabel = (result: Result, totalVotes: number): string =>
  `${result.label} — ${result.votes} ${
    result.votes === 1 ? "vote" : "votes"
  } (${percentage(result.votes, totalVotes)}%)`;

/** The visible control label for one option. */
export const voteLabel = (option: Result): string => `Vote: ${option.label}`;
