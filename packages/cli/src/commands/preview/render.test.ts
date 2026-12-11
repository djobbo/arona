import { describe, expect, it } from "vite-plus/test";
import { renderPreviewBody, renderPreviewHtml } from "./render";

describe("renderPreviewBody", () => {
  it("renders Discord Components V2 text, buttons and containers", () => {
    const html = renderPreviewBody("discord", {
      components: [
        {
          type: 17,
          components: [
            { type: 10, content: "**Count:** 3" },
            {
              type: 1,
              components: [
                { type: 2, style: 1, label: "+1" },
                { type: 2, style: 2, label: "Reset", disabled: true },
              ],
            },
          ],
        },
      ],
    });

    expect(html).toContain("<strong>Count:</strong> 3");
    expect(html).toContain("+1");
    expect(html).toContain("disabled");
    expect(html).toContain('class="container"');
  });

  it("escapes user text and unknown component JSON", () => {
    const html = renderPreviewBody("discord", {
      components: [
        { type: 10, content: "<script>alert(1)</script>" },
        { type: 999, content: "<img onerror=1>" },
      ],
    });

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img onerror");
    expect(html).toContain("&lt;script&gt;");
  });

  it("renders Slack sections, actions and dividers", () => {
    const html = renderPreviewBody("slack", [
      { type: "section", text: { type: "mrkdwn", text: "**Hello** world" } },
      {
        type: "actions",
        elements: [
          { type: "button", text: { type: "plain_text", text: "Open" }, style: "primary" },
        ],
      },
      { type: "divider" },
    ]);

    expect(html).toContain("<strong>Hello</strong> world");
    expect(html).toContain("button primary");
    expect(html).toContain("<hr");
  });
});

describe("renderPreviewHtml", () => {
  it("includes the snapshot and platform label", () => {
    const html = renderPreviewHtml({
      platform: "discord",
      component: "counter",
      snapshot: { components: [{ type: 10, content: "hi" }] },
    });

    expect(html).toContain("counter");
    expect(html).toContain("discord preview");
    expect(html).toContain("snapshot JSON");
    expect(html).toContain("&quot;content&quot;: &quot;hi&quot;");
  });
});
