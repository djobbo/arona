import { Blocks, component } from "@arona/platform-slack";
import * as Wizard from "../components/wizard";
import { limitsFor } from "../limits";
import { buttonRows, line } from "./view";

const limits = limitsFor("slack");
const maxChoices = limits.controlsPerGroup * (limits.groupsPerMessage - 1);

const choiceLabel = (step: Wizard.Step, answer: string | null): string =>
  step.choices.find((choice) => choice.id === answer)?.label ?? "No answer";

/** A multi-step wizard for Slack. */
export const WizardComponent = component({
  name: "KitWizard",
  props: Wizard.Props,
  model: Wizard.Model,
  message: Wizard.Message,
  events: Wizard.Event,
}).make({
  init: ($) => Wizard.init($.props),
  update: ($, message) => {
    const next = Wizard.transition($.model, message, $.props);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const step = Wizard.current(model, h.props);
    const answer = Wizard.answerOf(model, model.step);
    const shown = step === undefined ? [] : step.choices.slice(0, maxChoices);
    const hidden = step === undefined ? 0 : step.choices.length - shown.length;
    const editing = model.status === "editing" && step !== undefined;
    const choiceRows = editing
      ? buttonRows(
          h,
          shown.map((choice) => ({
            label: choice.label,
            ...(answer === choice.id ? { style: "primary" as const } : {}),
            onClick: Wizard.Message.Chose({ step: model.step, choiceId: choice.id }),
          })),
        )
      : [];
    const navRows = editing
      ? buttonRows(h, [
          {
            label: Wizard.backLabel(h.props),
            disabled: model.step === 0,
            onClick: Wizard.Message.ClickedBack(),
          },
          {
            label: Wizard.cancelLabel(h.props),
            style: "danger",
            onClick: Wizard.Message.ClickedCancel(),
          },
          {
            label: Wizard.nextLabel(model, h.props),
            style: "primary",
            onClick: Wizard.Message.ClickedNext(),
          },
        ])
      : [];
    return Blocks(h, {
      children: [
        line(h, Wizard.progress(model, h.props)),
        ...(step === undefined ? [] : [line(h, `${step.title} (${choiceLabel(step, answer)})`)]),
        ...(hidden > 0 ? [line(h, `${hidden} more choices are not shown.`)] : []),
        ...(model.error === null ? [] : [line(h, model.error)]),
        ...choiceRows,
        ...navRows,
        ...(model.status === "completed"
          ? [
              line(h, "Completed."),
              ...h.props.steps.map((declared, at) =>
                line(h, `${declared.title}: ${choiceLabel(declared, Wizard.answerOf(model, at))}`),
              ),
            ]
          : model.status === "cancelled"
            ? [line(h, "Cancelled.")]
            : []),
      ],
    });
  },
});
