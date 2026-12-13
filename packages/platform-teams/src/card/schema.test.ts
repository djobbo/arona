import { Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  AdaptiveCardSchema,
  ADAPTIVE_CARD_SCHEMA_URL,
  ADAPTIVE_CARD_VERSION,
  type AdaptiveCard,
} from "./schema";

describe("AdaptiveCardSchema", () => {
  it("round-trips text, facts, images, inputs and actions", () => {
    const card = {
      type: "AdaptiveCard",
      version: ADAPTIVE_CARD_VERSION,
      $schema: ADAPTIVE_CARD_SCHEMA_URL,
      fallbackText: "Build finished",
      body: [
        { type: "TextBlock", id: "title", text: "Build finished", wrap: true },
        {
          type: "FactSet",
          id: "facts",
          facts: [
            { title: "Branch", value: "main" },
            { title: "Duration", value: "42s" },
          ],
        },
        { type: "Image", id: "logo", url: "https://example.com/logo.png", altText: "logo" },
        {
          type: "Input.Text",
          id: "comment",
          label: "Comment",
          placeholder: "Optional",
          isMultiline: true,
          isRequired: false,
        },
      ],
      actions: [
        {
          type: "Action.Execute",
          id: "ar1.session.0.retry",
          title: "Retry",
          verb: "ar1.session.0.retry",
          data: { actionId: "ar1.session.0.retry" },
        },
      ],
    } satisfies AdaptiveCard;

    const encoded = Schema.encodeSync(AdaptiveCardSchema)(card);
    const decoded = Schema.decodeSync(AdaptiveCardSchema)(encoded);

    expect(decoded).toEqual(card);
  });
});
