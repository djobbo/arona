import { Effect } from "effect";
import type { GoogleChatMessage } from "../schema";
import type {
  GoogleChatSendRequest,
  GoogleChatTransportShape,
  GoogleChatUpdateRequest,
} from "./types";

/** Options for the deterministic in-memory transport. */
export interface FakeGoogleChatTransportOptions {
  /** The message id prefix. Defaults to `msg`. */
  readonly idPrefix?: string | undefined;
}

const spaceOf = (messageName: string): string | undefined => {
  const separator = messageName.indexOf("/messages/");
  return separator < 0 ? undefined : messageName.slice(0, separator);
};

const messageOf = (
  name: string,
  space: string | undefined,
  request: {
    readonly message: {
      readonly text?: string | undefined;
      readonly cardsV2: GoogleChatMessage["cardsV2"];
    };
    readonly thread?: GoogleChatMessage["thread"];
  },
): GoogleChatMessage => ({
  name,
  ...(space === undefined ? {} : { space }),
  ...(request.thread === undefined ? {} : { thread: request.thread }),
  ...(request.message.text === undefined ? {} : { text: request.message.text }),
  ...(request.message.cardsV2 === undefined ? {} : { cardsV2: request.message.cardsV2 }),
});

/**
 * A Google Chat transport that records every request and returns deterministic
 * message names. It never touches the network and never reads credentials.
 */
export class FakeGoogleChatTransport implements GoogleChatTransportShape {
  readonly sent: Array<GoogleChatSendRequest> = [];
  readonly updated: Array<GoogleChatUpdateRequest> = [];
  readonly #idPrefix: string;
  #counter = 0;

  constructor(options: FakeGoogleChatTransportOptions = {}) {
    this.#idPrefix = options.idPrefix ?? "msg";
  }

  readonly send = (request: GoogleChatSendRequest): Effect.Effect<GoogleChatMessage> =>
    Effect.sync(() => {
      this.sent.push(request);
      this.#counter += 1;
      return messageOf(
        `${request.space}/messages/${this.#idPrefix}-${this.#counter}`,
        request.space,
        {
          message: request.message,
          ...(request.thread === undefined ? {} : { thread: request.thread }),
        },
      );
    });

  readonly update = (request: GoogleChatUpdateRequest): Effect.Effect<GoogleChatMessage> =>
    Effect.sync(() => {
      this.updated.push(request);
      return messageOf(request.messageName, spaceOf(request.messageName), {
        message: request.message,
      });
    });
}
