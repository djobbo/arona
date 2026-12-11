import { Effect, Layer, Ref, Schema } from "effect";
import { BillingProviderError } from "./errors";
import type {
  BillingEvent,
  BillingProviderShape,
  CheckoutRequest,
  CheckoutSession,
  ProviderEntitlement,
  WebhookRequest,
} from "./billing";
import { BillingEvent as BillingEventSchema, BillingProvider } from "./billing";
import type { Sku } from "./schema";

export interface FakeBillingProviderOptions {
  readonly name?: string;
  readonly entitlements?: ReadonlyArray<ProviderEntitlement>;
  readonly skus?: ReadonlyArray<Sku>;
  readonly checkoutBaseUrl?: string;
  /** When set, webhook requests must carry this `x-fake-signature`. */
  readonly webhookSecret?: string;
}

/** Extra controls on the deterministic fake. */
export interface FakeBillingProviderShape extends BillingProviderShape {
  readonly seed: (entitlements: ReadonlyArray<ProviderEntitlement>) => Effect.Effect<void>;
  readonly encodeWebhook: (event: BillingEvent) => string;
  readonly webhookRequest: (event: BillingEvent) => WebhookRequest;
  readonly entitlements: Effect.Effect<ReadonlyArray<ProviderEntitlement>>;
}

interface FakeState {
  readonly checkoutCount: number;
  readonly entitlements: ReadonlyArray<ProviderEntitlement>;
}

const providerError = (
  provider: string,
  operation: string,
  message: string,
): BillingProviderError =>
  new BillingProviderError({
    provider,
    operation,
    message,
    code: "monetization/provider",
    repair: "Check the fake provider setup and the webhook payload.",
  });

/**
 * A deterministic, in-process provider for tests and local development.
 *
 * Checkout ids are `checkout_1`, `checkout_2`, ... and URLs contain no random
 * values. No method performs a network call.
 */
export const fakeBillingProvider = (
  options: FakeBillingProviderOptions = {},
): Effect.Effect<FakeBillingProviderShape> =>
  Effect.gen(function* () {
    const name = options.name ?? "fake";
    const state = yield* Ref.make<FakeState>({
      checkoutCount: 0,
      entitlements: options.entitlements ?? [],
    });

    const createCheckout = (
      input: CheckoutRequest,
    ): Effect.Effect<CheckoutSession, BillingProviderError> =>
      Effect.gen(function* () {
        if (
          options.skus !== undefined &&
          !options.skus.some((candidate) => candidate.id === input.skuId)
        ) {
          return yield* providerError(name, "createCheckout", `Unknown SKU ${input.skuId}`);
        }
        const count = yield* Ref.modify(state, (current) => {
          const next = current.checkoutCount + 1;
          return [next, { ...current, checkoutCount: next }];
        });
        const base = options.checkoutBaseUrl ?? "https://fake.billing/checkout";
        return {
          id: `checkout_${count}`,
          provider: name,
          subject: input.subject,
          skuId: input.skuId,
          url: `${base}/${count}?sku=${encodeURIComponent(input.skuId)}&subject=${encodeURIComponent(
            input.subject,
          )}`,
        };
      });

    const fetchEntitlements = (
      subject: string,
    ): Effect.Effect<ReadonlyArray<ProviderEntitlement>, BillingProviderError> =>
      Ref.get(state).pipe(
        Effect.map((current) =>
          current.entitlements.filter((entitlement) => entitlement.subject === subject),
        ),
      );

    const parseWebhook = (
      request: WebhookRequest,
    ): Effect.Effect<ReadonlyArray<BillingEvent>, BillingProviderError> =>
      Effect.gen(function* () {
        if (
          options.webhookSecret !== undefined &&
          request.headers["x-fake-signature"] !== options.webhookSecret
        ) {
          return yield* providerError(name, "parseWebhook", "Invalid webhook signature");
        }
        if (request.body.trim().length === 0) {
          return yield* providerError(name, "parseWebhook", "Empty webhook body");
        }
        const payload = yield* Schema.decodeEffect(
          Schema.fromJsonString(
            Schema.Union([BillingEventSchema, Schema.Array(BillingEventSchema)]),
          ),
        )(request.body).pipe(
          Effect.mapError(
            (cause) =>
              new BillingProviderError({
                provider: name,
                operation: "parseWebhook",
                message: "Webhook body is not a billing event",
                cause,
                code: "monetization/provider",
                repair: "Send a BillingEvent or an array of BillingEvents as JSON.",
              }),
          ),
        );
        return Array.isArray(payload) ? payload : [payload];
      });

    const encodeWebhook = (event: BillingEvent): string =>
      Schema.encodeSync(Schema.fromJsonString(BillingEventSchema))(event);

    const webhookRequest = (event: BillingEvent): WebhookRequest => ({
      body: encodeWebhook(event),
      headers:
        options.webhookSecret === undefined ? {} : { "x-fake-signature": options.webhookSecret },
    });

    return {
      name,
      createCheckout,
      fetchEntitlements,
      parseWebhook,
      seed: (entitlements) => Ref.update(state, (current) => ({ ...current, entitlements })),
      encodeWebhook,
      webhookRequest,
      entitlements: Ref.get(state).pipe(Effect.map((current) => current.entitlements)),
    };
  });

/** A provider layer for tests that read `BillingProvider` from context. */
export const FakeBillingProvider = {
  make: fakeBillingProvider,
  layer: (options: FakeBillingProviderOptions = {}): Layer.Layer<BillingProvider> =>
    Layer.effect(BillingProvider, fakeBillingProvider(options)),
} as const;
