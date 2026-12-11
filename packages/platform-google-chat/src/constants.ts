/** The fixed function name Google Chat sends back for every Arona card action. */
export const ACTION_FUNCTION = "arona_action";

/** The action parameter that carries the rendered node's stable action id. */
export const ACTION_ID_PARAMETER = "arona_action_id";

/**
 * Google Chat accepts parameter values up to 1000 characters. Arona uses the
 * same ceiling for the action id stored in the parameter.
 */
export const MAX_ACTION_ID_LENGTH = 1000;

/** The default Chat API base URL. */
export const GOOGLE_CHAT_BASE_URL = "https://chat.googleapis.com/v1";

/** The update mask used when an Arona message is edited in place. */
export const MESSAGE_UPDATE_MASK = "cardsV2,text";
