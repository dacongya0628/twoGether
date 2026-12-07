import { emitTo } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Window } from "@tauri-apps/api/window";
import { apiBaseUrl, apiRequest } from "../api/client";
import { cacheMailImage, loadMailImage, markMailLiked, selectFloatingMail, type InboxMail } from "./inbox-mail";
import { emitInboxMail } from "./events";
import { loadPetState } from "./storage";

export const EVENT_FLOATING_IMAGE = "twogether://inbox/floating-image";
let floating = Promise.resolve();

/** Prefer downloaded bytes so an opened picture remains available while offline. */
export async function inboxImageBlob(mail: InboxMail, token?: string, signal?: AbortSignal): Promise<Blob> {
  if (!mail.image || !mail.eventId) throw new Error("图片信息不完整");
  const cached = await loadMailImage(mail.eventId);
  if (cached) return cached;
  if (!token) throw new Error("请联网恢复桌面账号后重试");
  const response = await fetch(`${apiBaseUrl()}/inbox/messages/${encodeURIComponent(mail.eventId)}/image`, {
    headers: { Authorization: `Bearer ${token}` }, signal, cache: "no-store",
  });
  if (!response.ok) throw new Error(response.status === 410 ? "图片已过期，且尚未下载到本机" : "图片下载失败，请联网后重试");
  const blob = await response.blob();
  if (!["image/png", "image/jpeg"].includes(blob.type) || blob.size !== mail.image.size || blob.size > 5 * 1024 * 1024) throw new Error("图片数据校验失败");
  if (signal?.aborted) throw new Error("图片预览已关闭");
  await cacheMailImage(mail.eventId, blob);
  return blob;
}

/** Send a distinct like receipt; opening or floating an image never implies liking it. */
export async function likeInboxImage(mail: InboxMail, token?: string): Promise<void> {
  if (!mail.eventId || !mail.image || !token) throw new Error("请联网恢复桌面账号后再点赞");
  await apiRequest(`/inbox/messages/${encodeURIComponent(mail.eventId)}/like`, {
    method: "POST", token, signal: AbortSignal.timeout(15_000),
  });
  const mails = await markMailLiked(mail.id);
  await emitInboxMail(mails.length);
}

/** Export retained image bytes without changing the independent read or like receipt. */
export async function exportInboxImage(mail: InboxMail, action: "save" | "wallpaper", token?: string): Promise<boolean> {
  const blob = await inboxImageBlob(mail, token);
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("图片读取失败，请重试"));
    reader.readAsDataURL(blob);
  });
  const result = await invoke<string | null>(action === "save" ? "save_inbox_image" : "set_inbox_wallpaper", { dataUrl });
  return result !== null;
}

/** Serialize arrivals in one reusable window; automatic display must not activate it. */
export function floatInboxImage(id: string, focus = true): Promise<void> {
  const next = floating.then(async () => {
    if (!focus && !(await loadPetState()).autoFloatImages) return;
    const win = await Window.getByLabel("inbox-image");
    if (!win) throw new Error("图片窗口不可用，请重启桌面端");
    await selectFloatingMail(id);
    if (!await win.isVisible()) {
      await win.center();
      if (focus) await win.show();
      else {
        await win.setFocusable(false);
        try { await win.show(); }
        finally { await win.setFocusable(true); }
      }
    }
    if (focus) await win.setFocus();
    await emitTo("inbox-image", EVENT_FLOATING_IMAGE);
  });
  floating = next.catch(() => {});
  return next;
}
