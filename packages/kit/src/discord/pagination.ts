import {
  ActionRow,
  Button,
  Container,
  Text,
  component as discordComponent,
} from "@arona/platform-discord";
import * as Pagination from "../components/pagination";

/** A paginated message for Discord. */
export const PaginationComponent = discordComponent({
  name: "KitPagination",
  props: Pagination.Props,
  model: Pagination.Model,
  message: Pagination.Message,
}).make({
  init: ($) => Pagination.init($.props),
  update: ($, message) => Pagination.transition($.model, message),
  view: (h, model) => {
    const labels = Pagination.controlLabels();
    return Container(h, {
      children: [
        Text(h, Pagination.indicator(model, h.props.label)),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Secondary",
              disabled: !Pagination.canGoPrev(model),
              onClick: Pagination.Message.ClickedFirst(),
              children: [labels.first],
            }),
            Button(h, {
              style: "Secondary",
              disabled: !Pagination.canGoPrev(model),
              onClick: Pagination.Message.ClickedPrev(),
              children: [labels.previous],
            }),
            Button(h, {
              style: "Secondary",
              disabled: !Pagination.canGoNext(model),
              onClick: Pagination.Message.ClickedNext(),
              children: [labels.next],
            }),
            Button(h, {
              style: "Secondary",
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
