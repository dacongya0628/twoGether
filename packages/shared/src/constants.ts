/** REST API version prefix. */
export const API_PREFIX = "/api/v1";

/** WebSocket path placeholder for later phases. */
export const WS_PATH = "/ws";

/** Built-in character actions (phase 1/4). */
export const CHARACTER_ACTIONS = [
  "idle",
  "walk",
  "wave",
  "sit",
  "sleep",
  "read",
  "drink",
  "dance",
  "heart",
  "hug",
  "happy",
  "shy",
] as const;

/** Socket event name placeholders (dots avoided for Tauri compatibility elsewhere). */
export const SOCKET_EVENTS = {
  CHARACTER_ACTION: "character/action",
  CHARACTER_POSITION_UPDATE: "character/position/update",
  MESSAGE_SEND: "message/send",
  INTERACTION_INVITE: "interaction/invite",
  CLIENT_HEARTBEAT: "client/heartbeat",
  BINDING_CREATED: "binding/created",
  BINDING_REMOVED: "binding/removed",
  PARTNER_ONLINE: "partner/online",
  PARTNER_OFFLINE: "partner/offline",
  MESSAGE_RECEIVED: "message/received",
} as const;
