/**
 * Backwards-compatible aliases for the unified Node wire.
 *
 * The gateway and Worker profiles now share the JSON serializer; the Node
 * profile only adds file and SVG attachment encoding.
 */
export {
  buildJsonModal as buildModal,
  buildJsonModal,
  createJsonWire,
  serializeJsonMessage,
} from "./wire-json";
export { nodeWire, serializeMessage } from "./wire-node";
