import { apiBaseUrl } from "../api/client";
import { getActions, type ActionId, type CharacterId } from "../character/animations";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import { desktopHeaders } from "./user";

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
  // Personal imports keep text mail without advertising private character or action identifiers.
  const personal = characterId.startsWith("local_");
  const actionIds = personal ? [] : getActions(characterId).map((item) => item.actionId);
  const params = new URLSearchParams({ characterId: personal ? "local" : characterId, actionIds: actionIds.join(",") || "idle" });
  const url = `${apiBaseUrl()}/inbox/${encodeURIComponent(code)}/stream?${params}`;
  const controller = new AbortController();
  void desktopHeaders().then((headers) => {
    if (controller.signal.aborted) return;
    return fetchEventSource(url, {
      headers, signal: controller.signal, openWhenHidden: true,
      /** Announce a connection only after authentication and SSE negotiation succeed. */
      async onopen(response) {
        if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("留言连接失败");
        handlers.onConnected?.();
      },
      /** Retry closed connections through the SSE library's existing retry behavior. */
      onclose() { throw new Error("留言连接已断开"); },
      /** Dispatch only actions advertised by the currently selected local character. */
      onmessage(event) {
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
      },
    });
  }).catch(() => {});

  return () => { controller.abort(); };
}
