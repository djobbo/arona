import { ActionRow, Container, Option, Select, component } from "@arona/platform-discord";
import * as Settings from "../components/settings";
import { limitsFor, withVisibleSelection } from "../limits";
import { buttonRows, line } from "./view";

const limits = limitsFor("discord");
const maxFields = limits.groupsPerMessage - 1;

/** A settings panel for Discord. */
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
      const selected = Settings.selectionOf(model, field.id);
      if (field.kind === "checkbox") {
        const checked = Settings.checkedOf(model, field.id);
        return [
          line(h, field.label),
          ...buttonRows(h, [
            {
              label: `${field.label}: ${checked ? "On" : "Off"}`,
              style: checked ? "Success" : "Secondary",
              disabled: cancelled,
              onClick: Settings.Message.Toggled({ fieldId: field.id, checked: !checked }),
            },
          ]),
        ];
      }
      const choices = Settings.fieldChoices(field);
      if (field.kind === "radio") {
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
              style: selected === choice.id ? "Success" : "Secondary",
              disabled: cancelled,
              onClick: Settings.Message.Selected({ fieldId: field.id, value: choice.id }),
            })),
          ),
          ...(visible.length < choices.length
            ? [line(h, `${choices.length - visible.length} more choices are not shown.`)]
            : []),
        ];
      }
      const visible = withVisibleSelection(
        choices,
        limits.optionsPerSelect,
        (choice) => choice.id === selected,
      );
      return [
        line(h, field.label),
        ActionRow(h, {
          children: [
            Select(h, {
              placeholder: field.label,
              disabled: cancelled,
              onChange: (interaction) =>
                Settings.Message.Selected({
                  fieldId: field.id,
                  value: interaction.values[0] ?? "",
                }),
              children: visible.map((choice) =>
                Option(h, {
                  value: choice.id,
                  label: choice.label,
                  selected: choice.id === selected,
                }),
              ),
            }),
          ],
        }),
      ];
    });
    return Container(h, {
      children: [
        line(h, h.props.title),
        ...fieldElements,
        ...(hidden > 0 ? [line(h, `${hidden} more fields are not shown.`)] : []),
        ...buttonRows(h, [
          {
            label: Settings.saveLabel(h.props),
            style: "Primary",
            disabled: !Settings.canSave(model),
            onClick: Settings.Message.ClickedSave(),
          },
          {
            label: Settings.resetLabel(h.props),
            style: "Secondary",
            disabled: cancelled,
            onClick: Settings.Message.ClickedReset(),
          },
          {
            label: Settings.cancelLabel(h.props),
            style: "Danger",
            onClick: Settings.Message.ClickedCancel(),
          },
        ]),
        ...(model.status === "saved" ? [line(h, "Settings saved.")] : []),
        ...(cancelled ? [line(h, "Settings cancelled.")] : []),
      ],
    });
  },
});
