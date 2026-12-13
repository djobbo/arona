import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ActionRow, Button, Container, Text, component } from "@arona/platform-discord";

const PaginationMessage = UiSchema.TaggedEnum({
  ClickedPage: { page: Schema.Finite },
});

const totalItems = 47;
const pageSize = 10;
const pageCount = Math.max(1, Math.ceil(totalItems / pageSize));

export const Pagination = component({
  name: "Pagination",
  model: Schema.Struct({ page: Schema.Finite }),
  message: PaginationMessage,
}).make({
  init: () => ({ page: 1 }),
  update: {
    ClickedPage: ($, message) => $.evolve({ page: Math.max(1, Math.min(pageCount, message.page)) }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, "Browse characters."),
        Text(h, `Page \`${model.page}\` / \`${pageCount}\``),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Secondary",
              disabled: model.page <= 1,
              onClick: PaginationMessage.ClickedPage({ page: 1 }),
              children: ["<<"],
            }),
            Button(h, {
              style: "Secondary",
              disabled: model.page <= 1,
              onClick: PaginationMessage.ClickedPage({ page: model.page - 1 }),
              children: ["<"],
            }),
            Button(h, {
              style: "Secondary",
              disabled: model.page >= pageCount,
              onClick: PaginationMessage.ClickedPage({ page: model.page + 1 }),
              children: [">"],
            }),
            Button(h, {
              style: "Secondary",
              disabled: model.page >= pageCount,
              onClick: PaginationMessage.ClickedPage({ page: pageCount }),
              children: [">>"],
            }),
          ],
        }),
        Text(h, "-# Showing up to 10 characters per page."),
      ],
    }),
});
