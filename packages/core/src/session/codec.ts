import { Effect, Schema } from "effect";
import {
  MessageSessionSchema,
  storeError,
  type MessageSession,
  type SessionStoreError,
} from "./schema";

/**
 * The neutral field bag a columnar store persists.
 *
 * SQL and DynamoDB both flatten a message reference into three columns and
 * store `props`, `state` and `timers` as JSON text. Keeping that mapping here
 * means a new session field is added once, not once per adapter.
 */
export interface SessionFields {
  readonly id: string;
  readonly version: number;
  /** Internal write revision for stores that guard non-version writes. */
  readonly rev?: number | undefined;
  readonly status: MessageSession["status"];
  readonly component: string;
  readonly build: string;
  readonly props: string;
  readonly state?: string | undefined;
  readonly timers?: string | undefined;
  readonly messageId?: string | undefined;
  readonly channelId?: string | undefined;
  readonly guildId?: string | undefined;
  readonly ephemeral: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number | undefined;
  readonly lastInteractionId?: string | undefined;
}

export const encodeOptionalJson = (value: unknown): string | undefined =>
  value === undefined ? undefined : JSON.stringify(value);

const decodeJson = (text: string, label: string): Effect.Effect<unknown, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.mapError((cause) => storeError(`${label} failed to parse`, cause)),
  );

/** Flattens one session into the neutral persistence shape. */
export const fieldsOf = (
  session: MessageSession,
  options: { readonly rev?: number | undefined } = {},
): SessionFields => ({
  id: session.id,
  version: session.version,
  ...(options.rev === undefined ? {} : { rev: options.rev }),
  status: session.status,
  component: session.component,
  build: session.build,
  props: JSON.stringify(session.props ?? null),
  state: encodeOptionalJson(session.state),
  timers: encodeOptionalJson(session.timers),
  ...(session.message?.id === undefined ? {} : { messageId: session.message.id }),
  ...(session.message?.channelId === undefined ? {} : { channelId: session.message.channelId }),
  ...(session.message?.guildId === undefined ? {} : { guildId: session.message.guildId }),
  ephemeral: session.ephemeral,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  ...(session.expiresAt === undefined ? {} : { expiresAt: session.expiresAt }),
  ...(session.lastInteractionId === undefined
    ? {}
    : { lastInteractionId: session.lastInteractionId }),
});

/** Rebuilds and validates one session from the neutral persistence shape. */
export const sessionOf = (
  fields: SessionFields,
  label: string,
): Effect.Effect<MessageSession, SessionStoreError> =>
  Effect.gen(function* () {
    const props = yield* decodeJson(fields.props, `${label} props`);
    const state =
      fields.state === undefined || fields.state === ""
        ? undefined
        : yield* decodeJson(fields.state, `${label} state`);
    const timers =
      fields.timers === undefined || fields.timers === ""
        ? undefined
        : yield* decodeJson(fields.timers, `${label} timers`);
    const message =
      fields.messageId === undefined
        ? undefined
        : {
            id: fields.messageId,
            ...(fields.channelId === undefined ? {} : { channelId: fields.channelId }),
            ...(fields.guildId === undefined ? {} : { guildId: fields.guildId }),
          };
    return yield* Schema.decodeUnknownEffect(MessageSessionSchema)({
      id: fields.id,
      version: fields.version,
      status: fields.status,
      component: fields.component,
      build: fields.build,
      props,
      ...(state === undefined ? {} : { state }),
      ...(timers === undefined ? {} : { timers }),
      ...(message === undefined ? {} : { message }),
      ephemeral: fields.ephemeral,
      createdAt: fields.createdAt,
      updatedAt: fields.updatedAt,
      ...(fields.expiresAt === undefined ? {} : { expiresAt: fields.expiresAt }),
      ...(fields.lastInteractionId === undefined
        ? {}
        : { lastInteractionId: fields.lastInteractionId }),
    }).pipe(Effect.mapError((cause) => storeError(`${label} failed to decode`, cause)));
  });
