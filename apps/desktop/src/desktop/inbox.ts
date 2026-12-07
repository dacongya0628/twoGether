import { apiBaseUrl, apiRequest } from "../api/client";
import { getActions, type ActionId, type CharacterId } from "../character/animations";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import { desktopHeaders } from "./user";
import type { InboxImage } from "./inbox-mail";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const OWNED_CODE = /^V2-[A-F0-9]{32}$/;

/** Create a 6-char inbox short code. */
export function createInboxCode(): string {
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return out;
}

/** Get the stable share code using the current enabled desktop session. */
export async function issueInboxCode(token: string, signal?: AbortSignal): Promise<string> {
  const result = await apiRequest<{ code: string }>("/inbox/codes", { method: "POST", token, signal });
  if (!result || !OWNED_CODE.test(result.code)) throw new Error("收件码签发失败");
  return result.code;
}

/** Acknowledge only a concrete event selected by the user. */
export async function acknowledgeInboxMessage(eventId: string, token: string): Promise<void> {
  await apiRequest(`/inbox/messages/${encodeURIComponent(eventId)}/read`, {
    method: "POST", token, signal: AbortSignal.timeout(15_000),
  });
}

export interface InboxHandlers {
  onMessage: (text: string, eventId?: string, image?: InboxImage) => void;
  onAction: (actionId: ActionId) => void;
  onConnected?: () => void;
}

/** Open SSE to receive say-messages / remote actions. Returns a close function. */
export function subscribeInbox(code: string, handlers: InboxHandlers, characterId: CharacterId, token?: string): () => void {
  // Personal imports keep text mail without advertising private character or action identifiers.
  const personal = characterId.startsWith("local_");
  const actionIds = personal ? [] : getActions(characterId).map((item) => item.actionId);
  const params = new URLSearchParams({ characterId: personal ? "local" : characterId, actionIds: actionIds.join(",") || "idle", images: OWNED_CODE.test(code) ? "1" : "0" });
  const url = `${apiBaseUrl()}/inbox/${encodeURIComponent(code)}/stream?${params}`;
  const controller = new AbortController();
  const headersRequest = token ? Promise.resolve({ Authorization: `Bearer ${token}` }) : desktopHeaders();
  void headersRequest.then((headers) => {
    if (controller.signal.aborted) return;
    return fetchEventSource(url, {
      headers, signal: controller.signal, openWhenHidden: true,
      /** Announce a connection only after authentication and SSE negotiation succeed. */
      async onopen(response) {
        if (OWNED_CODE.test(code) && [401, 403, 404].includes(response.status)) {
          controller.abort();
          throw new Error("无权接收该收件码的留言");
        }
        if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("留言连接失败");
        handlers.onConnected?.();
      },
      /** Retry closed connections through the SSE library's existing retry behavior. */
      onclose() { throw new Error("留言连接已断开"); },
      /** Dispatch only actions advertised by the currently selected local character. */
      onmessage(event) {
        if (controller.signal.aborted) return;
        try {
          const data = JSON.parse(event.data) as {
            type?: string;
            text?: string;
            actionId?: string;
            id?: string;
            image?: InboxImage;
          };

          if (data.type === "action" || data.actionId) {
            const actionId = data.actionId as ActionId | undefined;
            if (actionId && actionIds.includes(actionId)) handlers.onAction(actionId);
            return;
          }

          if (data.type === "image" && OWNED_CODE.test(code) && data.id && data.image
            && ["image/png", "image/jpeg"].includes(data.image.mime)
            && data.image.width > 0 && data.image.width <= 4096 && data.image.height > 0 && data.image.height <= 4096
            && data.image.size > 0 && data.image.size <= 5 * 1024 * 1024) {
            handlers.onMessage(data.text?.trim() || "", data.id, data.image);
            return;
          }
          const text = data.text?.trim();
          if (text) handlers.onMessage(text, OWNED_CODE.test(code) && typeof data.id === "string" ? data.id : undefined);
        } catch {
          // ignore malformed payloads
        }
      },
    });
  }).catch(() => {});

  return () => { controller.abort(); };
}
