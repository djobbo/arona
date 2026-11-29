import { SlashCommand } from "@arona/discord";
import { Counter } from "./counter";

export const counter = SlashCommand.make("counter", {
  description: "Counting example command",
  component: Counter,
});
