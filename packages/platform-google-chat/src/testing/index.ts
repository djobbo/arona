import { Effect } from "effect";
import { ACTION_FUNCTION, ACTION_ID_PARAMETER } from "../constants";
import type { GoogleChatButton, GoogleChatMessagePayload } from "../schema";
import type { GoogleChatActionPayload, GoogleChatMessageRef } from "../transport/types";

export { FakeGoogleChatTransport } from "../transport/fake";
export type { FakeGoogleChatTransportOptions } from "../transport/fake";

/** A message ref with deterministic defaults. */
export const messageRef = (
  overrides: Partial<GoogleChatMessageRef> = {},
): GoogleChatMessageRef => ({
  space: "spaces/S1",
  ...overrides,
});

/** A fake card action with a recorded Effect-native acknowledgement. */
export const fakeAction = (
  actionId: string,
  options: {
    readonly messageName?: string | undefined;
    readonly actionFunction?: string | undefined;
  } = {},
) => {
  const acks: Array<void> = [];
  const payload: GoogleChatActionPayload = {
    action: {
      function: options.actionFunction ?? ACTION_FUNCTION,
      parameters: [{ key: ACTION_ID_PARAMETER, value: actionId }],
    },
    user: { name: "users/U1", displayName: "Tester" },
    space: { name: "spaces/S1", displayName: "Test space" },
    ...(options.messageName === undefined ? {} : { message: { name: options.messageName } }),
    ack: Effect.sync(() => {
      acks.push(undefined);
    }),
  };
  return { payload, acks };
};

/** The first button Arona rendered, across every card and section. */
export const firstButton = (
  payload: GoogleChatMessagePayload | undefined,
): GoogleChatButton | undefined => {
  for (const card of payload?.cardsV2 ?? []) {
    for (const section of card.card.sections) {
      for (const widget of section.widgets) {
        if ("buttonList" in widget) {
          const button = widget.buttonList.buttons[0];
          if (button !== undefined) return button;
        }
      }
    }
  }
  return undefined;
};

/** The stable action id carried by a rendered button. */
export const actionIdOfButton = (button: GoogleChatButton | undefined): string | undefined => {
  const onClick = button?.onClick;
  if (onClick === undefined || !("action" in onClick)) return undefined;
  for (const parameter of onClick.action.parameters ?? []) {
    if (parameter.key === ACTION_ID_PARAMETER) return parameter.value;
  }
  return undefined;
};
