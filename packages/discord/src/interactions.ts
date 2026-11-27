import type { Component } from "@effect/ui";
import type { Interaction } from "discord.js";
import type { MessageSessionStoreShape } from "@arona/core";
import type { DiscordMessageRoot } from "./root";

export type AnyComponent = Component.Members<string, any, any, any, any, any, any, any>;

export interface ResumableComponentOptions {
  /** Rebuilds live props from the stored props and the current interaction. */
  readonly decodeProps?: (props: unknown, interaction: Interaction) => unknown;
}

/** What the HTTP handler needs from a gateway or Worker client. */
export interface InteractionsClient {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
  handleInteraction(
    interaction: Interaction,
    options?: { readonly fresh?: boolean },
  ): Promise<void>;
  releaseSessionRoots(): Promise<void>;
  addRoot(root: DiscordMessageRoot): unknown;
  removeInteractionListener(uuid: string): unknown;
  registerComponent?(
    key: string,
    component: AnyComponent,
    options?: ResumableComponentOptions,
  ): unknown;
}
