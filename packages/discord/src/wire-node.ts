import { Resvg } from "@resvg/resvg-js";
import type { MessageAttachment } from "./model";
import type { DiscordNode } from "./node";
import type { MessageSnapshot } from "./types";
import {
  buildJsonModal,
  createJsonWire,
  serializeJsonMessage,
  type AttachmentEncoder,
} from "./wire-json";

const encoder: AttachmentEncoder = {
  file: (data, name): MessageAttachment => ({ name, data }),
  canvas: (svg, { width, name }): MessageAttachment => {
    const png = new Resvg(svg, {
      fitTo: { mode: "width", value: width },
      font: { loadSystemFonts: false },
    })
      .render()
      .asPng();
    return { name, data: png };
  },
};

/** Serializes a rendered tree, rendering SVG canvases to PNG attachments. */
export const serializeMessage = (root: DiscordNode): MessageSnapshot =>
  serializeJsonMessage(root, encoder);

/** Builds the modal a `modal` node describes as plain Components V2 JSON. */
export const buildModal = buildJsonModal;

/** The Node/gateway serializer: JSON Components V2 plus Resvg attachments. */
export const nodeWire = createJsonWire(encoder);
