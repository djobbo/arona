import {
  mountMessageOn,
  mountSessionMessageOn,
  type MountWireOptions,
  type SessionMountOptions,
} from "./session";
import { jsonWire } from "../wire/json";

/** Worker rendering options: plain JSON Components V2. */
export type MountJsonMessageOptions<LayerR = never, LayerE = never> = MountWireOptions<
  LayerR,
  LayerE
>;

/** Worker session options: a JSON wire plus persisted session state. */
export type WorkerSessionMountOptions<LayerR = never, LayerE = never> = SessionMountOptions<
  LayerR,
  LayerE
>;

/** Worker form of `mountMessage`: plain JSON Components V2, no Resvg. */
export const mountJsonMessage = mountMessageOn(jsonWire);

/** Worker form of `mountSessionMessage`. */
export const mountJsonSessionMessage = mountSessionMessageOn(jsonWire);
