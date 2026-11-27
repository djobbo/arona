import type { ModalSubmitInteractionLike } from "./modal";
import type { DiscordNode } from "./node";
import type { MessageSnapshot, ModalSubmitValues } from "./types";

/**
 * The platform serialization boundary.
 *
 * The Node/gateway profile uses discord.js builders and Resvg; the Worker
 * profile uses plain Components V2 JSON and no native Canvas. Everything
 * above this interface is shared.
 */
export interface DiscordWire {
  serializeMessage(root: DiscordNode): MessageSnapshot;
  buildModal(node: DiscordNode): unknown;
  modalValues(node: DiscordNode, interaction: ModalSubmitInteractionLike): ModalSubmitValues;
  collectModals(root: DiscordNode): DiscordNode[];
}
