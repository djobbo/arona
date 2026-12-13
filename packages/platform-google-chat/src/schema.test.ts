import { Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  GoogleChatCardAction,
  GoogleChatMessagePayload,
  type GoogleChatMessagePayload as GoogleChatMessagePayloadType,
} from "./schema";

const payload: GoogleChatMessagePayloadType = {
  cardsV2: [
    {
      cardId: "card-1",
      card: {
        header: {
          title: "Deploy",
          subtitle: "production",
          imageUrl: "https://example.test/icon.png",
          imageType: "CIRCLE",
        },
        sections: [
          {
            header: "Status",
            collapsible: true,
            uncollapsibleWidgetsCount: 1,
            widgets: [
              { textParagraph: { text: "All systems normal" } },
              {
                decoratedText: {
                  topLabel: "Build",
                  text: "#42",
                  bottomLabel: "passed",
                  startIcon: { iconUrl: "https://example.test/build.png" },
                  wrapText: true,
                },
              },
              {
                image: {
                  imageUrl: "https://example.test/chart.png",
                  altText: "Latency chart",
                },
              },
              {
                buttonList: {
                  buttons: [
                    {
                      text: "Retry",
                      onClick: {
                        action: {
                          function: "arona_action",
                          parameters: [{ key: "arona_action_id", value: "action-1" }],
                        },
                      },
                    },
                    {
                      text: "Open",
                      onClick: { openLink: { url: "https://example.test/run/42" } },
                    },
                  ],
                },
              },
              {
                selectionInput: {
                  type: "DROPDOWN",
                  name: "environment",
                  label: "Environment",
                  items: [
                    { text: "Production", value: "prod", selected: true },
                    { text: "Staging", value: "stage" },
                  ],
                  onChangeAction: {
                    function: "arona_action",
                    parameters: [{ key: "arona_action_id", value: "action-2" }],
                  },
                },
              },
              { divider: {} },
            ],
          },
        ],
      },
    },
  ],
};

describe("Cards v2 schema", () => {
  it("round-trips a complete message payload", () => {
    const encoded = Schema.encodeSync(GoogleChatMessagePayload)(payload);
    const decoded = Schema.decodeSync(GoogleChatMessagePayload)(encoded);
    expect(decoded).toEqual(payload);
  });

  it("decodes a card action with parameters and form inputs", () => {
    const decoded = Option.getOrUndefined(
      Schema.decodeOption(GoogleChatCardAction)({
        type: "CARD_CLICKED",
        action: {
          function: "arona_action",
          parameters: [{ key: "arona_action_id", value: "action-1" }],
        },
        user: { name: "users/U1", displayName: "Tester" },
        space: { name: "spaces/S1" },
        message: { name: "spaces/S1/messages/msg-1" },
        common: {
          formInputs: {
            environment: { stringInputs: { value: ["prod"] } },
          },
        },
      }),
    );

    expect(decoded?.action?.parameters?.[0]).toEqual({
      key: "arona_action_id",
      value: "action-1",
    });
    expect(decoded?.common?.formInputs?.["environment"]?.stringInputs?.value).toEqual(["prod"]);
  });

  it("rejects a malformed widget", () => {
    const malformed: Schema.Json = {
      cardsV2: [{ cardId: "card-1", card: { sections: [{ widgets: [{}] }] } }],
    };
    const decoded = Option.getOrUndefined(
      Schema.decodeUnknownOption(GoogleChatMessagePayload)(malformed),
    );
    expect(decoded).toBeUndefined();
  });
});
