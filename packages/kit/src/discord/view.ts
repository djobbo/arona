import {
  ActionRow,
  Button,
  type ButtonInteraction,
  type ButtonStyleName,
  type H,
  Text,
} from "@arona/platform-discord";
import type { View } from "effect/ui";
import { chunk } from "../limits";

/** One button a view wants in a row. */
export interface ButtonSpec<Msg> {
  readonly label: string;
  readonly style?: ButtonStyleName;
  readonly disabled?: boolean;
  readonly onClick?: View.Handler<Msg, ButtonInteraction>;
}

/** Builds one Discord action row from button specs. */
export const buttonRow = <Msg>(h: H<Msg>, specs: ReadonlyArray<ButtonSpec<Msg>>) =>
  ActionRow(h, {
    children: specs.map((spec) =>
      Button(h, {
        ...(spec.style === undefined ? {} : { style: spec.style }),
        ...(spec.disabled === undefined ? {} : { disabled: spec.disabled }),
        ...(spec.onClick === undefined ? {} : { onClick: spec.onClick }),
        children: [spec.label],
      }),
    ),
  });

/** Builds as many action rows as the buttons need, five to a row. */
export const buttonRows = <Msg>(h: H<Msg>, specs: ReadonlyArray<ButtonSpec<Msg>>) =>
  chunk(specs, 5).map((row) => buttonRow(h, row));

/** A text display line. */
export const line = <Msg>(h: H<Msg>, text: string) => Text(h, text);

/** A text display per line. */
export const lines = <Msg>(h: H<Msg>, values: ReadonlyArray<string>) =>
  values.map((value) => line(h, value));
