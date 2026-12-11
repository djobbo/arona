import { Blocks, component } from "@arona/platform-slack";
import * as Settings from "../components/settings";
import { limitsFor, withVisibleSelection } from "../limits";
import { buttonRows, line } from "./view";

const limits = limitsFor("slack");
const maxFields = limits.listItemsPerMessage;

/** A settings panel for Slack, using buttons for every field kind. */
export const SettingsComponent = component({
  name: "KitSettings",
  props: Settings.Props,
  model: Settings.Model,
  message: Settings.Message,
  events: Settings.Event,
}).make({
  init: ($) => Settings.init($.props),
  update: ($, message) => {
    const next = Settings.transition($.model, message, $.props);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const cancelled = model.status === "cancelled";
    const shown = h.props.fields.slice(0, maxFields);
    const hidden = h.props.fields.length - shown.length;
    const fieldElements = shown.flatMap((field) => {
      if (field.kind === "checkbox") {
        const checked = Settings.checkedOf(model, field.id);
        return [
          line(h, field.label),
          ...buttonRows(h, [
            {
              label: `${field.label}: ${checked ? "On" : "Off"}`,
              ...(checked ? { style: "primary" as const } : {}),
              disabled: cancelled,
              onClick: Settings.Message.Toggled({ fieldId: field.id, checked: !checked }),
            },
          ]),
        ];
      }
      const selected = Settings.selectionOf(model, field.id);
      const choices = Settings.fieldChoices(field);
      const visible = withVisibleSelection(
        choices,
        limits.controlsPerGroup,
        (choice) => choice.id === selected,
      );
      return [
        line(h, field.label),
        ...buttonRows(
          h,
          visible.map((choice) => ({
            label: choice.label,
            ...(selected === choice.id ? { style: "primary" as const } : {}),
            disabled: cancelled,
            onClick: Settings.Message.Selected({ fieldId: field.id, value: choice.id }),
          })),
        ),
        ...(visible.length < choices.length
          ? [line(h, `${choices.length - visible.length} more choices are not shown.`)]
          : []),
      ];
    });
    return Blocks(h, {
      children: [
        line(h, h.props.title),
        ...fieldElements,
        ...(hidden > 0 ? [line(h, `${hidden} more fields are not shown.`)] : []),
        ...buttonRows(h, [
          {
            label: Settings.saveLabel(h.props),
            style: "primary",
            disabled: !Settings.canSave(model),
            onClick: Settings.Message.ClickedSave(),
          },
          {
            label: Settings.resetLabel(h.props),
            disabled: cancelled,
            onClick: Settings.Message.ClickedReset(),
          },
          {
            label: Settings.cancelLabel(h.props),
            style: "danger",
            onClick: Settings.Message.ClickedCancel(),
          },
        ]),
        ...(model.status === "saved" ? [line(h, "Settings saved.")] : []),
        ...(cancelled ? [line(h, "Settings cancelled.")] : []),
      ],
    });
  },
});
