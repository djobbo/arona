import {
  Actions,
  Button,
  type H,
  type SlackActionPayload,
  Section,
  Text,
} from "@arona/platform-slack";
import type { View } from "effect/ui";
import { chunk } from "../limits";

/** One button a view wants in an Actions block. */
export interface ButtonSpec<Msg> {
  readonly label: string;
  readonly style?: "primary" | "danger";
  readonly disabled?: boolean;
  readonly onClick?: View.Handler<Msg, SlackActionPayload>;
}

/** Builds one Slack Actions block from button specs. */
export const buttonRow = <Msg>(h: H<Msg>, specs: ReadonlyArray<ButtonSpec<Msg>>) =>
  Actions(h, {
    children: specs.map((spec) =>
      Button(h, {
        ...(spec.style === undefined ? {} : { style: spec.style }),
        ...(spec.disabled === undefined ? {} : { disabled: spec.disabled }),
        ...(spec.onClick === undefined ? {} : { onClick: spec.onClick }),
        children: [spec.label],
      }),
    ),
  });

/** Builds one Actions block per group of 25 buttons. */
export const buttonRows = <Msg>(h: H<Msg>, specs: ReadonlyArray<ButtonSpec<Msg>>) =>
  chunk(specs, 25).map((row) => buttonRow(h, row));

/** A section holding one text line. */
export const line = <Msg>(h: H<Msg>, text: string) => Section(h, { children: [Text(h, text)] });

/** A section per line. */
export const lines = <Msg>(h: H<Msg>, values: ReadonlyArray<string>) =>
  values.map((value) => line(h, value));
