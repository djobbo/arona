import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ActionRow, Button, Container, Text, component } from "@arona/platform-discord";

const DeployApprovalMessage = UiSchema.TaggedEnum({
  ClickedApprove: {},
  ClickedDeny: {},
});

export const DeployApproval = component({
  name: "DeployApproval",
  model: Schema.Struct({ decision: Schema.String }),
  message: DeployApprovalMessage,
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
        Text(h, "Approve this request?"),
        Text(h, pending ? "Awaiting a decision." : `Decision: \`${model.decision}\``),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Success",
              disabled: !pending,
              onClick: DeployApprovalMessage.ClickedApprove(),
              children: ["Approve"],
            }),
            Button(h, {
              style: "Danger",
              disabled: !pending,
              onClick: DeployApprovalMessage.ClickedDeny(),
              children: ["Deny"],
            }),
          ],
        }),
      ],
    });
  },
});
