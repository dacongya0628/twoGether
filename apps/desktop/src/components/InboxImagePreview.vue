<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { Download, Heart, Maximize2, Minus, Plus, RotateCcw, Wallpaper } from "lucide-vue-next";
import { exportInboxImage, floatInboxImage, inboxImageBlob, likeInboxImage } from "../desktop/inbox-images";
import type { InboxMail } from "../desktop/inbox-mail";
import { useInboxCredential } from "../desktop/owned-inbox";

const props = defineProps<{ mail: InboxMail; floating?: boolean }>();
const emit = defineEmits<{ ready: [id: string]; changed: [] }>();
const credential = useInboxCredential();
const viewport = ref<HTMLElement | null>(null);
const imageUrl = ref("");
const error = ref("");
const busy = ref(false);
const exporting = ref<"save" | "wallpaper" | null>(null);
const status = ref("");
const liked = ref(false);
const retry = ref(0);
const zoom = ref(1);
const fit = ref(1);
const imageStyle = computed(() => ({
  width: `${(props.mail.image?.width ?? 1) * fit.value * zoom.value}px`,
  height: `${(props.mail.image?.height ?? 1) * fit.value * zoom.value}px`,
}));
let resize: ResizeObserver | undefined;

/** Fit the whole picture inside the available viewport before applying the explicit zoom. */
function fitImage() {
  const box = viewport.value;
  const image = props.mail.image;
  if (box && image) fit.value = Math.min(1, box.clientWidth / image.width, box.clientHeight / image.height);
}

watch([() => props.mail.id, credential, retry], async (_value, _old, cleanup) => {
  const mail = props.mail;
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 20_000);
  let url = "";
  let current = true;
  cleanup(() => {
    current = false;
    request.abort();
    clearTimeout(timeout);
    URL.revokeObjectURL(url);
    resize?.disconnect();
  });
  imageUrl.value = "";
  error.value = "";
  status.value = "";
  exporting.value = null;
  liked.value = Boolean(mail.liked);
  zoom.value = 1;
  try {
    const blob = await inboxImageBlob(mail, credential.value, request.signal);
    if (request.signal.aborted) return;
    url = URL.createObjectURL(blob);
    const image = new Image();
    image.src = url;
    await image.decode();
    if (request.signal.aborted) return;
    imageUrl.value = url;
    await nextTick();
    resize = new ResizeObserver(fitImage);
    if (viewport.value) resize.observe(viewport.value);
    fitImage();
    emit("ready", mail.id);
  } catch (cause) {
    if (!current) return;
    if (!request.signal.aborted) error.value = cause instanceof Error ? cause.message : "图片加载失败，请重试";
    else if (props.mail.id === mail.id) error.value = "图片加载超时，请重试";
  } finally { clearTimeout(timeout); }
}, { immediate: true });

/** Send a like only from the recipient's button and retain the picture on failure. */
async function like() {
  if (busy.value || exporting.value || liked.value) return;
  const mail = props.mail;
  busy.value = true;
  error.value = "";
  status.value = "";
  try {
    await likeInboxImage(mail, credential.value);
    if (props.mail.id !== mail.id) return;
    liked.value = true;
    emit("changed");
  } catch (cause) {
    if (props.mail.id === mail.id) error.value = cause instanceof Error ? cause.message : "点赞失败，请重试";
  } finally { busy.value = false; }
}

/** Export the current picture explicitly and ignore results after a different arrival is shown. */
async function exportImage(action: "save" | "wallpaper") {
  if (exporting.value || busy.value) return;
  const mail = props.mail;
  exporting.value = action;
  error.value = "";
  status.value = "";
  try {
    const completed = await exportInboxImage(mail, action, credential.value);
    if (props.mail.id === mail.id && completed) status.value = action === "save" ? "图片已保存" : "已设为桌面壁纸";
  } catch (cause) {
    if (props.mail.id === mail.id) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (props.mail.id === mail.id) exporting.value = null;
  }
}

/** Float only the explicitly previewed picture. */
async function floatImage() {
  try { await floatInboxImage(props.mail.id); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : "悬浮窗口打开失败"; }
}

onBeforeUnmount(() => resize?.disconnect());
</script>

<template>
  <div class="image-preview" :class="{ floating }">
    <div ref="viewport" class="image-viewport" :aria-busy="!imageUrl && !error">
      <div v-if="imageUrl" class="image-canvas">
        <img :src="imageUrl" :style="imageStyle" alt="伙伴发来的图片" draggable="false" />
      </div>
      <p v-else-if="!error" class="image-state" role="status">正在加载图片…</p>
      <div v-else class="image-state"><p role="status">{{ error }}</p><button type="button" @click="retry++">重新加载</button></div>
    </div>
    <p v-if="imageUrl && error" class="image-error" role="status">{{ error }}</p>
    <p v-else-if="status" class="image-status" role="status">{{ status }}</p>
    <div class="image-tools">
      <div v-if="floating" class="zoom-tools" aria-label="图片缩放">
        <button type="button" title="缩小" aria-label="缩小图片" :disabled="!imageUrl || zoom <= 0.5" @click="zoom = Math.max(0.5, zoom - 0.25)"><Minus :size="17" /></button>
        <output>{{ Math.round(zoom * 100) }}%</output>
        <button type="button" title="放大" aria-label="放大图片" :disabled="!imageUrl || zoom >= 3" @click="zoom = Math.min(3, zoom + 0.25)"><Plus :size="17" /></button>
        <button type="button" title="适应窗口" aria-label="适应窗口" :disabled="!imageUrl" @click="zoom = 1"><RotateCcw :size="16" /></button>
      </div>
      <button v-else type="button" :disabled="!imageUrl" @click="floatImage"><Maximize2 :size="16" /> 悬浮到桌面</button>
      <div class="image-actions">
        <button type="button" :disabled="!imageUrl || busy || Boolean(exporting)" :aria-busy="exporting === 'save'" @click="exportImage('save')"><Download :size="16" aria-hidden="true" />{{ exporting === 'save' ? '保存中…' : '保存图片' }}</button>
        <button type="button" :disabled="!imageUrl || busy || Boolean(exporting)" :aria-busy="exporting === 'wallpaper'" @click="exportImage('wallpaper')"><Wallpaper :size="16" aria-hidden="true" />{{ exporting === 'wallpaper' ? '设置中…' : '设为壁纸' }}</button>
        <button type="button" class="like-button" :disabled="!imageUrl || busy || Boolean(exporting) || liked" :aria-pressed="liked" @click="like"><Heart :size="16" :fill="liked ? 'currentColor' : 'none'" aria-hidden="true" />{{ liked ? '已点赞' : busy ? '发送中…' : '点赞' }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.image-preview { display: flex; flex-direction: column; gap: 16px; min-height: 0; margin-top: 20px; font: inherit; }
.image-preview:first-child { margin-top: 0; }
.image-viewport { position: relative; height: 280px; max-height: 44vh; min-height: 120px; overflow: auto; background: #f5eff2; border: 1px solid #f0e5eb; border-radius: 6px; }
.image-canvas { display: grid; place-items: center; min-width: 100%; min-height: 100%; width: max-content; height: max-content; }
img { display: block; max-width: none; object-fit: contain; }
.image-state { display: grid; align-content: center; justify-items: center; gap: 8px; min-height: 100%; padding: 20px; margin: 0; text-align: center; line-height: 1.7; color: #85818b; font-size: 12px; }
.image-state p { margin: 0; }
.image-tools, .zoom-tools, .image-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.image-tools { justify-content: space-between; gap: 12px; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 8px 12px; border: 1px solid #eddee7; border-radius: 6px; background: #fff; color: #695a68; cursor: pointer; font: inherit; font-size: 12px; }
button:hover:not(:disabled) { background: #fff2f6; }
button:focus-visible { outline: 2px solid #b94c6d; outline-offset: 2px; }
button:disabled { opacity: .55; cursor: default; }
.like-button { color: #b94c6d; background: #fff1f6; border-color: #ecd1dd; }
.image-error { color: #b34a62; font-size: 12px; line-height: 1.6; margin: 0; }
.image-status { color: #695a68; font-size: 12px; line-height: 1.6; margin: 0; }
.floating { flex: 1; margin: 0; }
.floating .image-viewport { flex: 1; height: auto; max-height: none; min-height: 0; }
.floating .image-tools { flex-direction: column; align-items: stretch; flex-shrink: 0; }
.floating .zoom-tools { justify-content: center; }
.floating .image-actions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.floating .image-actions button { padding: 8px 6px; white-space: nowrap; }
.zoom-tools { flex-wrap: nowrap; gap: 4px; }
.zoom-tools button { width: 32px; min-height: 34px; padding: 0; }
output { width: 42px; text-align: center; font-size: 11px; font-variant-numeric: tabular-nums; }
</style>
