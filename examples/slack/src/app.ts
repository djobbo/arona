import {
  Actions,
  Blocks,
  Button,
  Context,
  Divider,
  Header,
  Image,
  Input,
  Markdown,
  Modal,
  Option,
  Section,
  Select,
  Text,
  TextInput,
  component,
} from "@arona/platform-slack";
import { UiSchema } from "effect/ui";
import { Option as EffectOption, Schema } from "effect";

const SlackActionWithOption = Schema.Struct({
  selected_option: Schema.optional(Schema.Struct({ value: Schema.String })),
});

const selectedOptionValue = (action: unknown): string | undefined => {
  const decoded = Schema.decodeUnknownOption(SlackActionWithOption)(action);
  return EffectOption.isSome(decoded) ? decoded.value.selected_option?.value : undefined;
};

const AppMessage = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  ClickedReset: {},
  ClickedCustom: {},
  CustomSubmitted: { count: Schema.Finite },
  PickedStep: { step: Schema.Finite },
});

/** An interactive Block Kit message with a shared counter. */
export const App = component({
  name: "SlackCounter",
  model: Schema.Struct({ count: Schema.Finite, step: Schema.Finite, open: Schema.Boolean }),
  message: AppMessage,
}).make({
  init: () => ({ count: 0, step: 1, open: false }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + $.model.step }),
    ClickedReset: ($) => $.evolve({ count: 0 }),
    ClickedCustom: ($) => $.evolve({ open: true }),
    CustomSubmitted: ($, message) => $.evolve({ open: false, count: message.count }),
    PickedStep: ($, message) => $.evolve({ step: message.step }),
  },
  view: (h, model) =>
    Blocks(h, {
      children: [
        Header(h, "Counter"),
        Section(h, { children: [Text(h, `:wave: Count: *${model.count}*`)] }),
        Context(h, {
          children: [
            Markdown(h, `Each click adds *${model.step}*.`),
            Image(h, {
              url: "https://raw.githubusercontent.com/djobbo/arona/main/docs/src/assets/arona-logo.svg",
              altText: "Arona",
            }),
          ],
        }),
        Divider(h),
        Actions(h, {
          children: [
            Button(h, {
              style: "primary",
              onClick: AppMessage.ClickedIncrement(),
              children: ["+"],
            }),
            Button(h, {
              onClick: AppMessage.ClickedCustom(),
              children: ["Set exact"],
            }),
            Button(h, {
              style: "danger",
              onClick: AppMessage.ClickedReset(),
              disabled: model.count === 0,
              confirm: {
                title: "Reset the counter?",
                text: "This sets the count back to zero.",
                confirm: "Reset",
                deny: "Keep",
                style: "danger",
              },
              children: ["Reset"],
            }),
          ],
        }),
        Actions(h, {
          children: [
            Select(h, {
              actionId: "step",
              placeholder: "Pick a step",
              initialValue: String(model.step),
              onChange: (payload) =>
                AppMessage.PickedStep({
                  step: Number(selectedOptionValue(payload.action) ?? 1),
                }),
              children: [
                Option(h, { value: "1", label: "1" }),
                Option(h, { value: "5", label: "5" }),
                Option(h, { value: "10", label: "10" }),
              ],
            }),
          ],
        }),
        ...(model.open
          ? [
              Modal(h, {
                title: "Set the count",
                submit: "Save",
                onSubmit: (submitted) =>
                  AppMessage.CustomSubmitted({
                    count: Number(submitted.values.count?.value ?? 0),
                  }),
                children: [
                  Input(h, {
                    label: "Count",
                    hint: "A whole number",
                    children: [
                      TextInput(h, {
                        actionId: "count",
                        placeholder: String(model.count),
                      }),
                    ],
                  }),
                ],
              }),
            ]
          : []),
      ],
    }),
});
