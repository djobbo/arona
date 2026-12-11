import { Blocks, component } from "@arona/platform-slack";
import * as Sla from "../components/sla";
import { line } from "./view";

/** A countdown to an absolute deadline for Slack. */
export const SlaComponent = component({
  name: "KitSla",
  props: Sla.Props,
  model: Sla.Model,
  message: Sla.Message,
}).make({
  init: ($) => Sla.init($.props),
  update: ($, message) => Sla.transition($.model, message),
  subscriptions: ({ model, props }) => Sla.tickSubscriptions(model, props),
  view: (h, model) =>
    Blocks(h, {
      children: [
        line(h, Sla.caption(model, h.props)),
        ...(Sla.urgency(model, h.props) === "warning" ? [line(h, "Due soon.")] : []),
      ],
    }),
});
