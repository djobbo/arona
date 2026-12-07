import { ActionRow, Button, type H } from "@arona/platform-discord";

/** First, previous, next, and last page controls. */
export const Pagination = <Msg>(
  h: H<Msg>,
  options: {
    readonly page: number;
    readonly pageCount: number | undefined;
    readonly previousDisabled: boolean;
    readonly nextDisabled: boolean;
    readonly onPage: (page: number) => Msg;
  },
) => {
  const pageLabel = `Page ${options.page}${options.pageCount === undefined ? "" : ` / ${options.pageCount}`}`;
  const lastPage = options.pageCount ?? 1;
  return ActionRow(h, {
    children: [
      Button(h, {
        style: "Secondary",
        onClick: () => options.onPage(1),
        disabled: options.previousDisabled,
        children: ["<<"],
      }),
      Button(h, {
        style: "Primary",
        onClick: () => options.onPage(options.page - 1),
        disabled: options.previousDisabled,
        children: ["<"],
      }),
      Button(h, {
        style: "Secondary",
        disabled: true,
        children: [pageLabel],
      }),
      Button(h, {
        style: "Primary",
        onClick: () => options.onPage(options.page + 1),
        disabled: options.nextDisabled,
        children: [">"],
      }),
      Button(h, {
        style: "Secondary",
        onClick: () => options.onPage(lastPage),
        disabled: options.nextDisabled,
        children: [">>"],
      }),
    ],
  });
};
