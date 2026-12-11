import { Actions, Blocks, Button, Divider, Markdown, Section, Text } from "@arona/platform-slack";
import type { H } from "@arona/platform-slack";
import { Match } from "effect";
import {
  type AgentBlock,
  type AgentPresentation,
  type AgentRenderOptions,
  toolStatusLabel,
} from "./presentation";

const approvalHint = (reasonMode: "modal" | "thread" | "text"): string =>
  reasonMode === "modal"
    ? "Choose Approve or Reject. Rejection opens a reason prompt."
    : reasonMode === "thread"
      ? "Choose Approve or Reject. Reply in the thread to add a reason."
      : 'Reply with "approve" or "reject".';

const markdown = <Msg>(h: H<Msg>, text: string) => Section(h, { children: [Markdown(h, text)] });

const renderBlock = <Msg>(h: H<Msg>, block: AgentBlock, options: AgentRenderOptions<Msg>) =>
  Match.value(block).pipe(
    Match.tag("Heading", (block) => markdown(h, `*${block.text}*`)),
    Match.tag("Status", (block) =>
      markdown(h, `*${block.label}*${block.detail === null ? "" : ` — ${block.detail}`}`),
    ),
    Match.tag("Progress", (block) => {
      const percent = block.percent === null ? "" : ` ${block.percent}%`;
      const detail = block.detail === null ? "" : `\n${block.detail}`;
      return markdown(h, `${block.bar}${percent} ${block.label}${detail}`);
    }),
    Match.tag("Tool", (block) =>
      markdown(
        h,
        `*${block.name}* — ${toolStatusLabel(block.status)}${
          block.summary === null ? "" : `: ${block.summary}`
        }`,
      ),
    ),
    Match.tag("Approval", (block) => {
      const heading = `*Approval: ${block.title}* — ${block.status}`;
      const detail = block.detail === null ? "" : `\n${block.detail}`;
      if (!block.canDecide) return markdown(h, `${heading}${detail}`);
      return Blocks(h, {
        children: [
          markdown(h, `${heading}${detail}\n${approvalHint(block.reasonMode)}`),
          Actions(h, {
            children: [
              Button(h, {
                actionId: `agent-approve-${block.approvalId}`,
                style: "primary",
                onClick: options.onDecision({
                  approvalId: block.approvalId,
                  decision: "approve",
                }),
                children: ["Approve"],
              }),
              Button(h, {
                actionId: `agent-reject-${block.approvalId}`,
                style: "danger",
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
      markdown(
        h,
        block.url === null
          ? `*Artifact:* ${block.name}`
          : `*Artifact:* <${block.url}|${block.name}>`,
      ),
    ),
    Match.tag("Citation", (block) =>
      markdown(
        h,
        `> <${block.url}|${block.title}>${block.snippet === null ? "" : `\n> ${block.snippet}`}`,
      ),
    ),
    Match.tag("Error", (block) =>
      markdown(h, `*Error*${block.code === null ? "" : ` (${block.code})`}: ${block.message}`),
    ),
    Match.tag("Handoff", (block) =>
      markdown(
        h,
        `*Handed off to ${block.to}*${block.reason === null ? "" : ` — ${block.reason}`}`,
      ),
    ),
    Match.tag("Completion", (block) =>
      markdown(h, `*Completed*${block.summary === null ? "" : ` — ${block.summary}`}`),
    ),
    Match.tag("Notice", (block) => Section(h, { children: [Text(h, block.message)] })),
    Match.tag("Divider", () => Divider(h)),
    Match.exhaustive,
  );

/**
 * Renders an agent presentation with Slack's public Block Kit helpers.
 *
 * Slack artifacts always render as links, approvals always carry their
 * reason hint in text, and every capability gap was already recorded by
 * `presentFor("slack", state)`.
 */
export const renderAgent = <Msg>(
  h: H<Msg>,
  presentation: AgentPresentation,
  options: AgentRenderOptions<Msg>,
) =>
  Blocks(h, {
    children: presentation.blocks.map((block) => renderBlock(h, block, options)),
  });
