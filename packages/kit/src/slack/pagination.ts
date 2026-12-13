import {
  Actions,
  Blocks,
  Button,
  Section,
  Text,
  component as slackComponent,
} from "@arona/platform-slack";
import * as Pagination from "../components/pagination";

/** A paginated message for Slack. */
export const PaginationComponent = slackComponent({
  name: "KitPagination",
  props: Pagination.Props,
  model: Pagination.Model,
  message: Pagination.Message,
}).make({
  init: ($) => Pagination.init($.props),
  update: ($, message) => Pagination.transition($.model, message),
  view: (h, model) => {
    const labels = Pagination.controlLabels();
    return Blocks(h, {
      children: [
        Section(h, {
          children: [Text(h, Pagination.indicator(model, h.props.label))],
        }),
        Actions(h, {
          children: [
            Button(h, {
              disabled: !Pagination.canGoPrev(model),
              onClick: Pagination.Message.ClickedFirst(),
              children: [labels.first],
            }),
            Button(h, {
              disabled: !Pagination.canGoPrev(model),
              onClick: Pagination.Message.ClickedPrev(),
              children: [labels.previous],
            }),
            Button(h, {
              disabled: !Pagination.canGoNext(model),
              onClick: Pagination.Message.ClickedNext(),
              children: [labels.next],
            }),
            Button(h, {
              disabled: !Pagination.canGoNext(model),
              onClick: Pagination.Message.ClickedLast(),
              children: [labels.last],
            }),
          ],
        }),
      ],
    });
  },
});
