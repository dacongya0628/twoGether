<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { GripHorizontal, X } from "lucide-vue-next";
import InboxImagePreview from "../components/InboxImagePreview.vue";
import { EVENT_FLOATING_IMAGE } from "../desktop/inbox-images";
import { loadFloatingMail, type InboxMail } from "../desktop/inbox-mail";
import { onInboxMail } from "../desktop/events";
import { loadDesktopUser } from "../desktop/user";

const mail = ref<InboxMail>();
const error = ref("");
const win = getCurrentWindow();
const stops: Array<() => void> = [];
let sequence = 0;

/** Reload the latest retained picture without treating automatic display as a read. */
async function showImage() {
  const current = ++sequence;
  try {
    await loadDesktopUser();
    const selected = await loadFloatingMail();
    if (current !== sequence) return;
    mail.value = selected;
    error.value = selected ? "" : "这张图片的本机留言记录已清理";
  } catch {
    if (current === sequence) error.value = "图片读取失败，请在留言信箱中重新打开";
  }
}

/** Hide the reusable window and unmount its preview to release image URLs and requests. */
async function closeImage() {
  sequence++;
  mail.value = undefined;
  await win.hide();
}

/** Move the native floating window from its dedicated drag handle. */
function drag(event: PointerEvent) {
  if (event.button === 0) void win.startDragging();
}

/** Keep Escape available even when focus is on the image controls. */
function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") void closeImage();
}

onMounted(async () => {
  stops.push(await listen(EVENT_FLOATING_IMAGE, showImage));
  stops.push(await win.onFocusChanged(({ payload }) => { if (payload) void showImage(); }));
  stops.push(await win.onCloseRequested(() => { sequence++; mail.value = undefined; }));
  stops.push(await onInboxMail(() => { if (mail.value) void showImage(); }));
  if (await win.isVisible()) await showImage();
  document.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  sequence++;
  stops.forEach((stop) => stop());
  document.removeEventListener("keydown", onKey);
});
</script>

<template>
  <main class="floating-image">
    <header>
      <div class="drag-handle" @pointerdown="drag"><GripHorizontal :size="16" aria-hidden="true" /><h1>伙伴的图片</h1></div>
      <button type="button" title="关闭悬浮图片" aria-label="关闭悬浮图片" @click="closeImage"><X :size="18" aria-hidden="true" /></button>
    </header>
    <p v-if="mail?.text" class="image-caption">{{ mail.text }}</p>
    <InboxImagePreview v-if="mail" :key="mail.id" :mail="mail" floating />
    <p v-else-if="error" class="empty-image" role="status">{{ error }}</p>
  </main>
</template>

<style scoped>
.floating-image { display: flex; flex-direction: column; gap: 12px; width: 100%; height: 100vh; padding: 16px; border: 1px solid #eddee7; border-top: 3px solid #c988a2; background: #fffbfd; color: #413e49; font: 13px "Microsoft YaHei", "PingFang SC", sans-serif; }
header { display: flex; align-items: center; gap: 12px; flex: 0 0 36px; color: #9b627b; }
.drag-handle { display: flex; align-items: center; gap: 8px; align-self: stretch; flex: 1; min-width: 0; cursor: move; user-select: none; }
h1 { color: #594450; font-size: 14px; font-weight: 600; margin: 0; }
.image-caption { flex-shrink: 0; max-height: 76px; overflow-y: auto; margin: 0; color: #695a68; font-size: 13px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
header button { display: grid; place-items: center; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #8c7380; cursor: pointer; }
header button:hover { background: #f9e6ee; }
header button:focus-visible { outline: 2px solid #b94c6d; outline-offset: 2px; }
.empty-image { flex: 1; display: grid; place-content: center; margin: 0; text-align: center; line-height: 1.7; color: #85818b; }
</style>
