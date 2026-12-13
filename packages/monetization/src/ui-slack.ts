import { Actions, Blocks, Button, Divider, Markdown, Section } from "@arona/platform-slack";
import type { H } from "@arona/platform-slack";
import { EntitlementDenied } from "./errors";
import type { PaywallContent, PlatformDegradation } from "./schema";
import { comparisonLines, trialLine } from "./ui";

export interface SlackPaywallOptions<Msg> {
  readonly content: PaywallContent;
  /** The message to emit when the upgrade CTA is pressed. */
  readonly onUpgrade?: Msg;
  readonly maxPlans?: number;
  readonly maxFeatures?: number;
  readonly maxTextLength?: number;
}

const DEFAULT_MAX_PLANS = 5;
const DEFAULT_MAX_FEATURES = 10;
/** Slack allows 50 blocks; leave room for the CTA and footer. */
const DEFAULT_MAX_BLOCKS = 45;
const DEFAULT_MAX_TEXT = 2_900;

/** Slack uses single asterisks for bold, so normalize neutral paywall text. */
const toSlackMrkdwn = (text: string): string => text.replace(/\*\*(.+?)\*\*/g, "*$1*");

const chunkLines = (lines: ReadonlyArray<string>, max: number): ReadonlyArray<string> => {
  const chunks: string[] = [];
  let current = "";
  for (const line of lines) {
    if (current.length === 0) {
      current = line;
      continue;
    }
    if (current.length + line.length + 1 > max) {
      chunks.push(current);
      current = line;
      continue;
    }
    current = `${current}\n${line}`;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

const planChunks = (
  content: PaywallContent,
  options: { readonly maxPlans?: number; readonly maxTextLength?: number },
): ReadonlyArray<ReadonlyArray<string>> => {
  const plans = content.plans.slice(0, options.maxPlans ?? DEFAULT_MAX_PLANS);
  const maxText = options.maxTextLength ?? DEFAULT_MAX_TEXT;
  return plans.map((plan) => {
    const label = `*${plan.name}* — ${plan.priceLabel} ${plan.intervalLabel}`;
    return chunkLines([label, ...comparisonLines(content, plan.id)], maxText);
  });
};

/**
 * Reports the explicit platform reductions Slack requires.
 *
 * Slack has no comparison table and a 50-block limit, so this renderer states
 * both rather than pretending the Discord layout survived unchanged.
 */
export const slackPaywallDegradations = (
  content: PaywallContent,
  options: {
    readonly maxPlans?: number;
    readonly maxFeatures?: number;
    readonly maxTextLength?: number;
    readonly maxBlocks?: number;
  } = {},
): ReadonlyArray<PlatformDegradation> => {
  const maxPlans = options.maxPlans ?? DEFAULT_MAX_PLANS;
  const maxFeatures = options.maxFeatures ?? DEFAULT_MAX_FEATURES;
  const maxBlocks = options.maxBlocks ?? DEFAULT_MAX_BLOCKS;
  const degradations: PlatformDegradation[] = [];

  if (content.features.length > 0) {
    degradations.push({
      code: "slack.feature-comparison-text",
      message: "Slack has no table block; the feature comparison renders as mrkdwn.",
    });
  }
  if (content.plans.length > maxPlans) {
    degradations.push({
      code: "slack.plan-limit",
      message: `Slack paywall shows ${maxPlans} of ${content.plans.length} plans.`,
    });
  }
  if (content.features.length > maxFeatures) {
    degradations.push({
      code: "slack.feature-limit",
      message: `Slack paywall shows ${maxFeatures} of ${content.features.length} features.`,
    });
  }
  const sections = planChunks(content, options).reduce((total, chunks) => total + chunks.length, 0);
  if (sections + 6 > maxBlocks) {
    degradations.push({
      code: "slack.block-limit",
      message: `Slack paywall needs ${sections + 6} blocks; the limit is ${maxBlocks}.`,
    });
  }
  return degradations;
};

/**
 * A Block Kit paywall for Slack.
 *
 * Compose it from inside a component view:
 *
 * ```ts
 * view: (h) => SlackPaywall(h, { content, onUpgrade: Message.UpgradeClicked() })
 * ```
 */
export const SlackPaywall = <Msg>(h: H<Msg>, options: SlackPaywallOptions<Msg>) => {
  const { content } = options;
  const plans = content.plans.slice(0, options.maxPlans ?? DEFAULT_MAX_PLANS);
  const features = content.features.slice(0, options.maxFeatures ?? DEFAULT_MAX_FEATURES);
  const visible = { ...content, plans: content.plans.slice(0, plans.length), features };

  const cta =
    content.upgradeUrl !== undefined
      ? Button(h, { style: "primary", url: content.upgradeUrl, children: [content.upgradeLabel] })
      : options.onUpgrade === undefined
        ? undefined
        : Button(h, {
            style: "primary",
            onClick: options.onUpgrade,
            children: [content.upgradeLabel],
          });

  return Blocks(h, {
    children: [
      Section(h, { children: [Markdown(h, `*${content.headline}*`)] }),
      Section(h, { children: [Markdown(h, toSlackMrkdwn(content.body))] }),
      ...(content.trial === undefined
        ? []
        : [
            Section(h, {
              children: [Markdown(h, `:hourglass_flowing_sand: ${trialLine(content.trial)}`)],
            }),
          ]),
      Divider(h),
      ...planChunks(visible, options).flatMap((chunks) =>
        chunks.map((chunk) => Section(h, { children: [Markdown(h, chunk)] })),
      ),
      ...(cta === undefined ? [] : [Actions(h, { children: [cta] })]),
      Divider(h),
      ...(content.footer === undefined
        ? []
        : [Section(h, { children: [Markdown(h, toSlackMrkdwn(content.footer))] })]),
    ],
  });
};

/** Renders the paywall already carried by a {@link EntitlementDenied}. */
export const SlackDenialPaywall = <Msg>(
  h: H<Msg>,
  options: Omit<SlackPaywallOptions<Msg>, "content"> & { readonly denial: EntitlementDenied },
) => {
  const { denial, ...rest } = options;
  return SlackPaywall(h, { ...rest, content: denial.paywall });
};
