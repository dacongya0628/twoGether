import { apiBaseUrl } from "../api/client";
import { getActions, type ActionId, type CharacterId } from "../character/animations";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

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
  const actionIds = getActions(characterId).map((item) => item.actionId);
  const params = new URLSearchParams({ characterId, actionIds: actionIds.join(",") });
  const url = `${apiBaseUrl()}/inbox/${encodeURIComponent(code)}/stream?${params}`;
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
        if (actionId && actionIds.includes(actionId)) handlers.onAction(actionId);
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
