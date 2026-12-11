import { Container, component } from "@arona/platform-discord";
import * as States from "../components/states";
import { buttonRows, line } from "./view";

/** A loading, empty, error or ready panel for Discord. */
export const StatePanelComponent = component({
  name: "KitStatePanel",
  props: States.Props,
  model: States.Model,
  message: States.Message,
  events: States.Event,
}).make({
  init: ($) => States.init($.props),
  update: ($, message) => {
    const next = States.transition($.model, message);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const headline = h.props.title ?? States.headline(model.state);
    const detail = States.detail(model, h.props);
    return Container(h, {
      children: [
        line(h, headline),
        ...(detail === undefined ? [] : [line(h, detail)]),
        ...(States.canRetry(model.state)
          ? buttonRows(h, [
              {
                label: States.retryLabel(h.props),
                style: "Secondary",
                onClick: States.Message.ClickedRetry(),
              },
            ])
          : []),
      ],
    });
  },
});
