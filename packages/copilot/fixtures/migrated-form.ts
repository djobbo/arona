import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import {
  ActionRow,
  Button,
  Container,
  Label,
  Modal,
  Text,
  TextInput,
  component,
} from "@arona/platform-discord";

const FeedbackFormMessage = UiSchema.TaggedEnum({
  ClickedOpen: {},
  SubmittedForm: {
    summary: Schema.String,
    details: Schema.String,
  },
});

export const FeedbackForm = component({
  name: "FeedbackForm",
  model: Schema.Struct({
    open: Schema.Boolean,
    summary: Schema.String,
    details: Schema.String,
    submitted: Schema.Boolean,
  }),
  message: FeedbackFormMessage,
}).make({
  init: () => ({
    open: false,
    summary: "",
    details: "",
    submitted: false,
  }),
  update: {
    ClickedOpen: ($) => $.evolve({ open: true }),
    SubmittedForm: ($, message) =>
      $.evolve({
        open: false,
        submitted: true,
        summary: message.summary,
        details: message.details,
      }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, "Feedback"),
        Text(h, model.submitted ? "Response recorded." : "No response yet."),
        model.submitted ? Text(h, `Summary: \`${model.summary}\``) : false,
        model.submitted ? Text(h, `Details: \`${model.details}\``) : false,
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: FeedbackFormMessage.ClickedOpen(),
              children: ["Submit"],
            }),
          ],
        }),
        model.open
          ? Modal(h, {
              title: "Feedback",
              onSubmit: (payload) =>
                FeedbackFormMessage.SubmittedForm({
                  summary: payload.values.summary ?? "",
                  details: payload.values.details ?? "",
                }),
              children: [
                Label(h, {
                  label: "Summary",
                  children: [
                    TextInput(h, {
                      name: "summary",
                      style: "Short",
                      required: true,
                      maxLength: 120,
                    }),
                  ],
                }),
                Label(h, {
                  label: "Details",
                  children: [
                    TextInput(h, {
                      name: "details",
                      style: "Paragraph",
                      maxLength: 1000,
                    }),
                  ],
                }),
              ],
            })
          : false,
      ],
    }),
});
