import { BotNode } from "@arona/core";
import { describe, expect, it } from "@effect/vitest";
import { serializeCard } from "./serialize";

const node = (tag: string, id: string = tag) => new BotNode(tag, id);

const textNode = (value: string) => {
  const leaf = new BotNode("#text", `text-${value}`, true);
  leaf.text = value;
  return leaf;
};

const content = (tag: "text" | "fact", value: string, id: string = tag) => {
  const element = node(tag, id);
  element.append(textNode(value));
  return element;
};

const submit = (id: string, title: string = id) => {
  const action = node("submit", id);
  action.customId = id;
  action.append(textNode(title));
  return action;
};

const rootWith = (...children: BotNode[]) => {
  const root = node("#root");
  const card = node("card");
  for (const child of children) card.append(child);
  root.append(card);
  return root;
};

describe("serializeCard", () => {
  it("serializes text, fact sets, images and actions", () => {
    const facts = node("factSet", "facts");
    const branch = content("fact", "main", "branch");
    branch.attrs.title = "Branch";
    facts.append(branch);

    const image = node("image", "logo");
    image.props.url = "https://example.com/logo.png";
    image.props.altText = "logo";

    const actions = node("actions", "actions-1");
    actions.append(submit("retry", "Retry"));

    const serialized = serializeCard(
      rootWith(content("text", "Hello", "title"), facts, image, actions),
    );

    expect(serialized.card).toEqual({
      type: "AdaptiveCard",
      version: "1.5",
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
      body: [
        { type: "TextBlock", id: "title", text: "Hello", wrap: true },
        {
          type: "FactSet",
          id: "facts",
          facts: [{ title: "Branch", value: "main" }],
        },
        {
          type: "Image",
          id: "logo",
          url: "https://example.com/logo.png",
          altText: "logo",
        },
      ],
      actions: [
        {
          type: "Action.Execute",
          id: "retry",
          title: "Retry",
          verb: "retry",
          data: { actionId: "retry" },
        },
      ],
    });
    expect(serialized.cardId).toMatch(/^[0-9a-f]{8}$/);
    expect(serialized.unsupported).toEqual([]);
  });

  it("serializes typed inputs", () => {
    const input = node("input", "input-1");
    input.attrs.inputId = "count";
    input.attrs.kind = "number";
    input.attrs.label = "Count";

    const text = node("input", "input-2");
    text.attrs.inputId = "comment";
    text.attrs.multiline = "";

    const serialized = serializeCard(rootWith(input, text));

    expect(serialized.card.body).toEqual([
      { type: "Input.Number", id: "count", label: "Count" },
      { type: "Input.Text", id: "comment", isMultiline: true },
    ]);
  });

  it("degrades unsupported nodes instead of failing the render", () => {
    const unsupported = node("carousel", "carousel-1");
    const strayFact = content("fact", "orphan", "orphan");
    const straySubmit = submit("stray");

    const serialized = serializeCard(
      rootWith(content("text", "Still visible", "body"), unsupported, strayFact, straySubmit),
    );

    expect(serialized.card.body).toEqual([
      { type: "TextBlock", id: "body", text: "Still visible", wrap: true },
    ]);
    expect(serialized.card.actions).toBeUndefined();
    expect(serialized.unsupported).toEqual([
      "carousel",
      "fact outside factSet",
      "submit outside actions",
    ]);
  });

  it("serializes an OpenUrl action when a submit has a url", () => {
    const action = submit("docs", "Docs");
    action.attrs.url = "https://example.com/docs";
    const actions = node("actions");
    actions.append(action);

    const serialized = serializeCard(rootWith(actions));

    expect(serialized.card.actions).toEqual([
      {
        type: "Action.OpenUrl",
        id: "docs",
        title: "Docs",
        url: "https://example.com/docs",
      },
    ]);
  });
});
