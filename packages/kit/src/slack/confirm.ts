import { Blocks, component } from "@arona/platform-slack";
import * as Confirm from "../components/confirm";
import { buttonRow, line } from "./view";

/** A confirm/cancel prompt for Slack. */
export const ConfirmComponent = component({
  name: "KitConfirm",
  props: Confirm.Props,
  model: Confirm.Model,
  message: Confirm.Message,
  events: Confirm.Event,
}).make({
  init: ($) => Confirm.init($.props),
  update: ($, message) => {
    const next = Confirm.transition($.model, message);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const settled = Confirm.isSettled(model);
    const outcome = Confirm.outcome(model);
    return Blocks(h, {
      children: [
        line(h, h.props.prompt),
        ...(h.props.detail === undefined ? [] : [line(h, h.props.detail)]),
        buttonRow(h, [
          {
            label: Confirm.cancelLabel(h.props),
            disabled: settled,
            onClick: Confirm.Message.ClickedCancel(),
          },
          {
            label: Confirm.confirmLabel(h.props),
            style: h.props.destructive === true ? "danger" : "primary",
            disabled: settled,
            onClick: Confirm.Message.ClickedConfirm(),
          },
        ]),
        ...(outcome === undefined ? [] : [line(h, outcome)]),
      ],
    });
  },
});
