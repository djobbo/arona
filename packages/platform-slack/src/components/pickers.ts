import type { View } from "effect/ui";
import type { ConfirmOptions, SlackActionPayload } from "../types";
import type * as Slack from "../vocabulary";

export interface DatePickerOptions<Msg> {
  readonly actionId?: string;
  /** The initial date, in `YYYY-MM-DD` form. */
  readonly initialDate?: string;
  readonly placeholder?: string;
  readonly confirm?: ConfirmOptions;
  readonly onChange?: View.Handler<Msg, SlackActionPayload>;
}

/** A calendar date picker. */
export const DatePicker = <Msg>(h: Slack.H<Msg>, options: DatePickerOptions<Msg>) => {
  const base = h.datepicker
    .attr("customId", options.actionId)
    .attr("initialDate", options.initialDate)
    .attr("placeholder", options.placeholder)
    .prop("confirm", options.confirm);
  return options.onChange === undefined ? base : base.on("change", options.onChange);
};

export interface TimePickerOptions<Msg> {
  readonly actionId?: string;
  /** The initial time, in 24-hour `HH:mm` form. */
  readonly initialTime?: string;
  readonly placeholder?: string;
  /** An IANA timezone such as `Europe/London`, shown as hint text. */
  readonly timezone?: string;
  readonly confirm?: ConfirmOptions;
  readonly onChange?: View.Handler<Msg, SlackActionPayload>;
}

/** A time picker. */
export const TimePicker = <Msg>(h: Slack.H<Msg>, options: TimePickerOptions<Msg>) => {
  const base = h.timepicker
    .attr("customId", options.actionId)
    .attr("initialTime", options.initialTime)
    .attr("placeholder", options.placeholder)
    .attr("timezone", options.timezone)
    .prop("confirm", options.confirm);
  return options.onChange === undefined ? base : base.on("change", options.onChange);
};
