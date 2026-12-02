import type { DiscordInteraction } from "../model";
import type { DiscordNode } from "../node";
import type { MessageSnapshot, ModalSubmitValues } from "../types";

/**
 * The platform serialization boundary.
 *
 * Both profiles use Components V2 JSON. The Node profile adds Resvg file
 * encoding; the Worker profile stays URL-only. Everything above this
 * interface is shared.
 */
export interface DiscordWire {
  serializeMessage(root: DiscordNode): MessageSnapshot;
  buildModal(node: DiscordNode): unknown;
  modalValues(node: DiscordNode, interaction: DiscordInteraction): ModalSubmitValues;
  /** Modals in document order; pass the host's pre-order list to avoid a walk. */
  collectModals(root: DiscordNode, nodes?: ReadonlyArray<DiscordNode>): DiscordNode[];
}
