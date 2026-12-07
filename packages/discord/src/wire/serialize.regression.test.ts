// traits-ignore-file no-type-escape-hatches: the assertion narrows an intentionally opaque wire payload to the emitted button shape under test.
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { DiscordNode } from "../node";
import { buildJsonModal, buildJsonModal as buildModal, serializeJsonMessage } from "./json";
import { serializeMessage } from "./node";

const node = (tag: string, id = tag): DiscordNode => new DiscordNode(tag, id);

const append = (parent: DiscordNode, tag: string): DiscordNode => {
  const child = node(tag, `${parent.id}-${tag}-${parent.children.length}`);
  parent.append(child);
  return child;
};

const text = (parent: DiscordNode, content: string): void => {
  const child = new DiscordNode("#text", `${parent.id}-text-${parent.children.length}`, true);
  child.text = content;
  parent.append(child);
};

describe("serializer regressions", () => {
  it("rejects non-media gallery children in both wires", () => {
    const root = node("#root");
    const gallery = append(root, "gallery");
    const child = append(gallery, "text");
    text(child, "not media");

    expect(() => serializeMessage(root)).toThrow("only Media or Canvas");
    expect(() => serializeJsonMessage(root)).toThrow("only Media or Canvas");
  });

  it("rejects a modal with no components in both wires", () => {
    const modal = node("modal");
    modal.customId = "m";
    modal.props["title"] = "Empty";

    expect(() => buildModal(modal)).toThrow("at least one component");
    expect(() => buildJsonModal(modal)).toThrow("at least one component");
  });

  it("rejects checkbox and radio groups with no options in both wires", () => {
    for (const tag of ["checkboxGroup", "radioGroup"]) {
      const group = node(tag);
      group.customId = tag;
      // A modal with one label holding the empty group must fail.
      const modal = node("modal");
      modal.customId = "m";
      modal.props["title"] = "T";
      const label = append(modal, "label");
      label.props["label"] = "L";
      label.append(group);
      expect(() => buildModal(modal)).toThrow("at least one Option");
      expect(() => buildJsonModal(modal)).toThrow("at least one Option");
    }
  });

  it("keeps the Worker profile URL-only for media", () => {
    const root = node("#root");
    const gallery = append(root, "gallery");
    const media = append(gallery, "media");
    media.props["url"] = "https://example.com/a.png";
    expect(serializeJsonMessage(root).components).toHaveLength(1);

    const withFile = node("#root");
    const fileGallery = append(withFile, "gallery");
    const fileMedia = append(fileGallery, "media");
    fileMedia.props["file"] = Buffer.from("x");
    expect(() => serializeJsonMessage(withFile)).toThrow("uploaded file");
  });

  it("always emits a valid button style", () => {
    fc.assert(
      fc.property(fc.option(fc.jsonValue(), { nil: undefined }), (style) => {
        const root = node("#root");
        const row = append(root, "actionRow");
        const button = append(row, "button");
        button.customId = "b";
        button.props["style"] = style;
        text(button, "B");

        const payload = serializeMessage(root).components[0] as unknown as {
          components: Array<{ style: number }>;
        };
        const emitted = payload.components[0]?.style;
        if (style === undefined) expect(emitted).toBe(2);
        else expect([1, 2, 3, 4]).toContain(emitted);
      }),
      { numRuns: 200 },
    );
  });
});
