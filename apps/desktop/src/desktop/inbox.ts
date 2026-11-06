import { apiBaseUrl } from "../api/client";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Create a 6-char inbox short code. */
export function createInboxCode(): string {
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return out;
}

/** Open SSE to receive say-messages for this code. Returns a close function. */
export function subscribeInbox(
  code: string,
  onMessage: (text: string) => void,
): () => void {
  const url = `${apiBaseUrl()}/inbox/${encodeURIComponent(code)}/stream`;
  const source = new EventSource(url);

  source.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data) as { text?: string };
      const text = data.text?.trim();
      if (text) onMessage(text);
    } catch {
      // ignore malformed payloads
    }
  };

  return () => {
    source.close();
  };
}
