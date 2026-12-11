import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import {
  ActionRow,
  Button,
  Checkbox,
  Container,
  Label,
  Modal,
  RadioGroup,
  RadioOption,
  Text,
  TextInput,
  component,
} from "@arona/platform-discord";

const FeedbackFormMessage = UiSchema.TaggedEnum({
  ClickedOpen: {},
  SubmittedForm: {
    summary: Schema.String,
    details: Schema.String,
    follow_up: Schema.Boolean,
    rating: Schema.String,
  },
});

export const FeedbackForm = component({
  name: "FeedbackForm",
  model: Schema.Struct({
    open: Schema.Boolean,
    summary: Schema.String,
    details: Schema.String,
    follow_up: Schema.Boolean,
    rating: Schema.String,
    submitted: Schema.Boolean,
  }),
  message: FeedbackFormMessage,
}).make({
  init: () => ({
    open: false,
    summary: "",
    details: "",
    follow_up: true,
    rating: "good",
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
        follow_up: message.follow_up,
        rating: message.rating,
      }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, "Feedback"),
        Text(h, "-# Tell us how the release went."),
        Text(h, model.submitted ? "Response recorded." : "No response yet."),
        model.submitted ? Text(h, `Summary: \`${model.summary}\``) : false,
        model.submitted ? Text(h, `Details: \`${model.details}\``) : false,
        model.submitted ? Text(h, `Contact me: \`${model.follow_up}\``) : false,
        model.submitted ? Text(h, `Rating: \`${model.rating}\``) : false,
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: FeedbackFormMessage.ClickedOpen(),
              children: ["Send feedback"],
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
                  follow_up: payload.checkboxes.follow_up ?? false,
                  rating: payload.radioGroups.rating ?? "",
                }),
              children: [
                Label(h, {
                  label: "Summary",
                  children: [
                    TextInput(h, {
                      name: "summary",
                      style: "Short",
                      placeholder: "One line",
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
                      placeholder: "What happened?",
                      maxLength: 1000,
                    }),
                  ],
                }),
                Label(h, {
                  label: "Contact me",
                  children: [
                    Checkbox(h, {
                      name: "follow_up",
                      defaultChecked: true,
                    }),
                  ],
                }),
                Label(h, {
                  label: "Rating",
                  children: [
                    RadioGroup(h, {
                      name: "rating",
                      required: true,
                      children: [
                        RadioOption(h, {
                          value: "good",
                          label: "Good",
                          selected: true,
                        }),
                        RadioOption(h, {
                          value: "ok",
                          label: "OK",
                        }),
                        RadioOption(h, {
                          value: "bad",
                          label: "Bad",
                        }),
                      ],
                    }),
                  ],
                }),
              ],
            })
          : false,
      ],
    }),
});
