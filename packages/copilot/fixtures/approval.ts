import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ActionRow, Button, Container, Text, component } from "@arona/platform-discord";

const ApprovalCardMessage = UiSchema.TaggedEnum({
  ClickedApprove: {},
  ClickedDeny: {},
});

export const ApprovalCard = component({
  name: "ApprovalCard",
  model: Schema.Struct({ decision: Schema.String }),
  message: ApprovalCardMessage,
}).make({
  init: () => ({ decision: "" }),
  update: {
    ClickedApprove: ($) => $.evolve({ decision: "approved" }),
    ClickedDeny: ($) => $.evolve({ decision: "denied" }),
  },
  view: (h, model) => {
    const pending = model.decision === "";
    return Container(h, {
      children: [
        Text(h, "Approval needed"),
        Text(h, "-# Deployments wait for one reviewer."),
        Text(h, "Deploy build 42 to production?"),
        Text(h, pending ? "Awaiting a decision." : `Decision: \`${model.decision}\``),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Success",
              disabled: !pending,
              onClick: ApprovalCardMessage.ClickedApprove(),
              children: ["Deploy"],
            }),
            Button(h, {
              style: "Danger",
              disabled: !pending,
              onClick: ApprovalCardMessage.ClickedDeny(),
              children: ["Cancel"],
            }),
          ],
        }),
      ],
    });
  },
});
