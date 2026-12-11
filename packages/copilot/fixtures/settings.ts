import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Button, Container, Section, Text, component } from "@arona/platform-discord";

const SettingsMessage = UiSchema.TaggedEnum({
  ToggledNotifications: {},
  ToggledWeeklyDigest: {},
});

export const Settings = component({
  name: "Settings",
  model: Schema.Struct({
    notifications: Schema.Boolean,
    weekly_digest: Schema.Boolean,
  }),
  message: SettingsMessage,
}).make({
  init: () => ({
    notifications: true,
    weekly_digest: false,
  }),
  update: {
    ToggledNotifications: ($) => $.evolve({ notifications: (value) => !value }),
    ToggledWeeklyDigest: ($) => $.evolve({ weekly_digest: (value) => !value }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, "Notification settings"),
        Section(h, {
          accessory: Button(h, {
            style: model.notifications ? "Success" : "Secondary",
            onClick: SettingsMessage.ToggledNotifications(),
            children: [model.notifications ? "On" : "Off"],
          }),
          children: [Text(h, "**Notifications**")],
        }),
        Section(h, {
          accessory: Button(h, {
            style: model.weekly_digest ? "Success" : "Secondary",
            onClick: SettingsMessage.ToggledWeeklyDigest(),
            children: [model.weekly_digest ? "On" : "Off"],
          }),
          children: [
            Text(h, "**Weekly digest**"),
            Text(h, "A Monday summary in the announcements channel."),
          ],
        }),
      ],
    }),
});
