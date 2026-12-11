import { Match, Schema } from "effect";
import { Denial, DenialCode } from "./rbac.ts";

/**
 * A denial rendered for a person. The rendering deliberately hides the policy,
 * principal id, permission and resource scope so a response cannot be used to
 * enumerate permissions or users.
 */
export class DenialView extends Schema.Class<DenialView, { readonly brand: unique symbol }>(
  "DenialView",
)({
  code: Schema.String,
  message: Schema.String,
  /** HTTP status a host can use for the response. */
  status: Schema.Literals([401, 403, 500]),
  /** Whether retrying the same request can succeed without a policy change. */
  retryable: Schema.Boolean,
  repair: Schema.optionalKey(Schema.String),
}) {}

const render = (denial: Denial): DenialView =>
  Match.value(denial).pipe(
    Match.tagsExhaustive({
      UnknownPrincipal: () =>
        new DenialView({
          code: DenialCode.unknownPrincipal,
          message: "Sign in with an account that has access.",
          status: 401,
          retryable: false,
        }),
      DisabledPrincipal: () =>
        new DenialView({
          code: DenialCode.disabledPrincipal,
          message: "This account is disabled.",
          status: 403,
          retryable: false,
        }),
      UnknownRole: () =>
        new DenialView({
          code: DenialCode.unknownRole,
          message: "Access policy is unavailable.",
          status: 500,
          retryable: false,
          repair: "Ask an administrator to repair the role assignment.",
        }),
      NoMatchingGrant: () =>
        new DenialView({
          code: DenialCode.noMatchingGrant,
          message: "You do not have permission to perform this action.",
          status: 403,
          retryable: false,
        }),
      ExplicitlyDenied: () =>
        new DenialView({
          code: DenialCode.explicitlyDenied,
          message: "Access denied by policy.",
          status: 403,
          retryable: false,
        }),
    }),
  );

/** Renders a denial without leaking policy or identity details. */
export const renderDenial = (denial: Denial): DenialView => render(denial);
