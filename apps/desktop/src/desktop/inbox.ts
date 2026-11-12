import { apiBaseUrl } from "../api/client";
import { ACTIONS, type ActionId, type CharacterId } from "../character/animations";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ACTION_IDS = new Set<ActionId>(ACTIONS.map((item) => item.actionId));

/** Create a 6-char inbox short code. */
export function createInboxCode(): string {
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return out;
}

export interface InboxHandlers {
  onMessage: (text: string) => void;
  onAction: (actionId: ActionId) => void;
  onConnected?: () => void;
}

/** Open SSE to receive say-messages / remote actions. Returns a close function. */
export function subscribeInbox(code: string, handlers: InboxHandlers, characterId: CharacterId): () => void {
  const url = `${apiBaseUrl()}/inbox/${encodeURIComponent(code)}/stream?characterId=${encodeURIComponent(characterId)}`;
  const source = new EventSource(url);

  source.onopen = () => handlers.onConnected?.();
  source.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data) as {
        type?: string;
        text?: string;
        actionId?: string;
      };

      if (data.type === "action" || data.actionId) {
        const actionId = data.actionId as ActionId | undefined;
        if (actionId && ACTION_IDS.has(actionId)) handlers.onAction(actionId);
        return;
      }

      const text = data.text?.trim();
      if (text) handlers.onMessage(text);
    } catch {
      // ignore malformed payloads
    }
  };

  return () => {
    source.close();
  };
}
