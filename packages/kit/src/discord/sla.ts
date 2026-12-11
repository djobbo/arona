import { Container, component } from "@arona/platform-discord";
import * as Sla from "../components/sla";
import { line } from "./view";

/** A countdown to an absolute deadline for Discord. */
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
    Container(h, {
      children: [
        line(h, Sla.caption(model, h.props)),
        ...(Sla.urgency(model, h.props) === "warning" ? [line(h, "Due soon.")] : []),
      ],
    }),
});
