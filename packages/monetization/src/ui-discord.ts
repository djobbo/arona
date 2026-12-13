import { ActionRow, Button, Container, LinkButton, Separator, Text } from "@arona/platform-discord";
import type { H } from "@arona/platform-discord";
import { EntitlementDenied } from "./errors";
import type { PaywallContent, PlatformDegradation } from "./schema";
import { comparisonLines, trialLine } from "./ui";

export interface DiscordPaywallOptions<Msg> {
  readonly content: PaywallContent;
  /** The message to emit when the upgrade CTA is pressed. */
  readonly onUpgrade?: Msg;
  /** A named accent or hex color for the Components V2 container. */
  readonly accentColor?: string;
  readonly maxPlans?: number;
  readonly maxFeatures?: number;
  readonly maxTextLength?: number;
}

const DEFAULT_MAX_PLANS = 5;
const DEFAULT_MAX_FEATURES = 20;
const DEFAULT_MAX_TEXT = 3_800;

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

const limited = (content: PaywallContent, options: DiscordPaywallOptions<unknown>) => ({
  plans: content.plans.slice(0, options.maxPlans ?? DEFAULT_MAX_PLANS),
  features: content.features.slice(0, options.maxFeatures ?? DEFAULT_MAX_FEATURES),
});

/**
 * Reports the explicit choices this renderer made to fit Discord.
 *
 * The paywall is never silently truncated: every dropped plan or feature is
 * reported so the bot can log it or offer a shorter catalog.
 */
export const discordPaywallDegradations = (
  content: PaywallContent,
  options: {
    readonly maxPlans?: number;
    readonly maxFeatures?: number;
    readonly maxTextLength?: number;
  } = {},
): ReadonlyArray<PlatformDegradation> => {
  const plans = options.maxPlans ?? DEFAULT_MAX_PLANS;
  const features = options.maxFeatures ?? DEFAULT_MAX_FEATURES;
  const maxText = options.maxTextLength ?? DEFAULT_MAX_TEXT;
  const degradations: PlatformDegradation[] = [];

  if (content.plans.length > plans) {
    degradations.push({
      code: "discord.plan-limit",
      message: `Discord paywall shows ${plans} of ${content.plans.length} plans.`,
    });
  }
  if (content.features.length > features) {
    degradations.push({
      code: "discord.feature-limit",
      message: `Discord paywall shows ${features} of ${content.features.length} features.`,
    });
  }
  for (const plan of content.plans.slice(0, plans)) {
    const text = comparisonLines(content, plan.id).join("\n");
    if (text.length > maxText) {
      degradations.push({
        code: "discord.text-chunked",
        message: `Discord paywall splits ${plan.name}'s comparison across components.`,
      });
      break;
    }
  }
  return degradations;
};

/**
 * A Components V2 paywall for Discord.
 *
 * Compose it from inside a component view:
 *
 * ```ts
 * view: (h) => DiscordPaywall(h, { content, onUpgrade: Message.UpgradeClicked() })
 * ```
 */
export const DiscordPaywall = <Msg>(h: H<Msg>, options: DiscordPaywallOptions<Msg>) => {
  const { content } = options;
  const { plans, features } = limited(content, options);
  const maxText = options.maxTextLength ?? DEFAULT_MAX_TEXT;
  const visible = { ...content, plans: content.plans.slice(0, plans.length), features };

  const planTexts = plans.map((plan) => {
    const lines = comparisonLines(visible, plan.id);
    const label = `**${plan.name}** — ${plan.priceLabel} ${plan.intervalLabel}`;
    return chunkLines([label, ...lines], maxText).map((chunk) => Text(h, chunk));
  });

  const cta =
    content.upgradeUrl !== undefined
      ? LinkButton(h, { url: content.upgradeUrl, children: [content.upgradeLabel] })
      : options.onUpgrade === undefined
        ? undefined
        : Button(h, {
            style: "Primary",
            onClick: options.onUpgrade,
            children: [content.upgradeLabel],
          });

  return Container(h, {
    props: options.accentColor === undefined ? {} : { accentColor: options.accentColor },
    children: [
      Text(h, `# ${content.headline}`),
      Text(h, content.body),
      ...(content.trial === undefined ? [] : [Text(h, `⏳ ${trialLine(content.trial)}`)]),
      Separator(h, { divider: true }),
      Text(h, "## Plans"),
      ...planTexts.flat(),
      ...(cta === undefined ? [] : [ActionRow(h, { children: [cta] })]),
      Separator(h, { divider: true }),
      Text(h, "-# Compare what each plan includes above."),
      ...(content.footer === undefined ? [] : [Text(h, content.footer)]),
    ],
  });
};

/** Renders the paywall already carried by a {@link EntitlementDenied}. */
export const DiscordDenialPaywall = <Msg>(
  h: H<Msg>,
  options: Omit<DiscordPaywallOptions<Msg>, "content"> & { readonly denial: EntitlementDenied },
) => {
  const { denial, ...rest } = options;
  return DiscordPaywall(h, { ...rest, content: denial.paywall });
};
