import {
  ActionRow,
  Button,
  Container,
  Fragment,
  LinkButton,
  Separator,
  Text,
} from "@arona/platform-discord";
import type { H } from "@arona/platform-discord";
import { Match } from "effect";
import {
  type AgentBlock,
  type AgentPresentation,
  type AgentRenderOptions,
  toolStatusLabel,
} from "./presentation";

const approvalHint = (reasonMode: "modal" | "thread" | "text"): string =>
  reasonMode === "modal"
    ? "Choose **Approve** or **Reject**. Rejection opens a reason prompt."
    : reasonMode === "thread"
      ? "Choose **Approve** or **Reject**. Reply in the thread to add a reason."
      : 'Reply with "approve" or "reject".';

const renderBlock = <Msg>(h: H<Msg>, block: AgentBlock, options: AgentRenderOptions<Msg>) =>
  Match.value(block).pipe(
    Match.tag("Heading", (block) => Text(h, `## ${block.text}`)),
    Match.tag("Status", (block) =>
      Text(h, `**${block.label}**${block.detail === null ? "" : ` — ${block.detail}`}`),
    ),
    Match.tag("Progress", (block) => {
      const percent = block.percent === null ? "" : ` ${block.percent}%`;
      const detail = block.detail === null ? "" : `\n${block.detail}`;
      return Text(h, `${block.bar}${percent} ${block.label}${detail}`);
    }),
    Match.tag("Tool", (block) =>
      Text(
        h,
        `**${block.name}** — ${toolStatusLabel(block.status)}${
          block.summary === null ? "" : `: ${block.summary}`
        }`,
      ),
    ),
    Match.tag("Approval", (block) => {
      const heading = `**Approval: ${block.title}** — ${block.status}`;
      const detail = block.detail === null ? "" : `\n${block.detail}`;
      if (!block.canDecide) return Text(h, `${heading}${detail}`);
      return Fragment(h, {
        children: [
          Text(h, `${heading}${detail}\n${approvalHint(block.reasonMode)}`),
          ActionRow(h, {
            children: [
              Button(h, {
                style: "Primary",
                onClick: options.onDecision({
                  approvalId: block.approvalId,
                  decision: "approve",
                }),
                children: ["Approve"],
              }),
              Button(h, {
                style: "Danger",
                onClick: options.onDecision({
                  approvalId: block.approvalId,
                  decision: "reject",
                }),
                children: ["Reject"],
              }),
            ],
          }),
        ],
      });
    }),
    Match.tag("Artifact", (block) =>
      block.inline && block.url !== null
        ? ActionRow(h, {
            children: [LinkButton(h, { url: block.url, children: [block.name] })],
          })
        : Text(
            h,
            block.url === null
              ? `**Artifact:** ${block.name}`
              : `**Artifact:** [${block.name}](${block.url})`,
          ),
    ),
    Match.tag("Citation", (block) =>
      Text(
        h,
        `> [${block.title}](${block.url})${block.snippet === null ? "" : `\n> ${block.snippet}`}`,
      ),
    ),
    Match.tag("Error", (block) =>
      Text(h, `**Error**${block.code === null ? "" : ` (${block.code})`}: ${block.message}`),
    ),
    Match.tag("Handoff", (block) =>
      Text(h, `**Handed off to ${block.to}**${block.reason === null ? "" : ` — ${block.reason}`}`),
    ),
    Match.tag("Completion", (block) =>
      Text(h, `**Completed**${block.summary === null ? "" : ` — ${block.summary}`}`),
    ),
    Match.tag("Notice", (block) => Text(h, `_${block.message}_`)),
    Match.tag("Divider", () => Separator(h, { divider: true })),
    Match.exhaustive,
  );

/**
 * Renders an agent presentation with Discord's public Components V2 helpers.
 *
 * The component using this view passes `onDecision` to turn a button press
 * into its own message; that message is where the host calls
 * `AgentSession.approve` or `AgentSession.reject`.
 */
export const renderAgent = <Msg>(
  h: H<Msg>,
  presentation: AgentPresentation,
  options: AgentRenderOptions<Msg>,
) =>
  Container(h, {
    children: presentation.blocks.map((block) => renderBlock(h, block, options)),
  });
