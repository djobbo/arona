import { Blocks, component } from "@arona/platform-slack";
import * as Poll from "../components/poll";
import { limitsFor } from "../limits";
import { buttonRows, line } from "./view";

const limits = limitsFor("slack");
const maxOptions = limits.listItemsPerMessage;

/** A single-choice poll with live results for Slack. */
export const PollComponent = component({
  name: "KitPoll",
  props: Poll.Props,
  model: Poll.Model,
  message: Poll.Message,
  events: Poll.Event,
}).make({
  init: ($) => Poll.init($.props),
  update: ($, message) => {
    const next = Poll.transition($.model, message);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const vote = Poll.canVote(model);
    const shown = model.results.slice(0, maxOptions);
    const hidden = model.results.length - shown.length;
    return Blocks(h, {
      children: [
        line(h, h.props.question),
        ...model.results.map((result) => line(h, Poll.resultLabel(result, model.totalVotes))),
        ...buttonRows(
          h,
          shown.map((result) => ({
            label: Poll.voteLabel(result),
            ...(model.votedOptionId === result.id ? { style: "primary" as const } : {}),
            disabled: !vote,
            onClick: Poll.Message.Voted({ optionId: result.id }),
          })),
        ),
        ...(hidden > 0 ? [line(h, `${hidden} more options are not shown.`)] : []),
        ...(model.closed
          ? [line(h, "Poll closed.")]
          : model.votedOptionId !== null
            ? [line(h, "Thanks for voting.")]
            : buttonRows(h, [
                {
                  label: "Close poll",
                  onClick: Poll.Message.Closed(),
                },
              ])),
      ],
    });
  },
});
