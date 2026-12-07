<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
import { ChevronRight, Image, Mail, X } from "lucide-vue-next";
import { acknowledgeInboxMessage } from "../desktop/inbox";
import { markMailRead, type InboxMail } from "../desktop/inbox-mail";
import { useInboxCredential } from "../desktop/owned-inbox";
import InboxImagePreview from "./InboxImagePreview.vue";

const props = defineProps<{ mails: InboxMail[] }>();
const emit = defineEmits<{ changed: [] }>();
const credential = useInboxCredential();
const dialog = ref<HTMLDialogElement | null>(null);
const selected = ref<InboxMail | null>(null);
const receiptError = ref("");
let opened = 0;
let opener: HTMLButtonElement | null = null;

/** Invalidate late receipt errors when the detail closes or the view unmounts. */
function closeDetail() {
  opened++;
  selected.value = null;
  if (opener?.isConnected) opener.focus();
  opener = null;
}

/** Only this row's explicit open button can trigger a receipt, after its detail renders. */
async function openDetail(id: string) {
  const mail = props.mails.find((item) => item.id === id);
  const target = dialog.value;
  if (!mail || !target || target.open) return;
  const token = credential.value;
  const sequence = ++opened;
  opener = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  selected.value = mail;
  receiptError.value = "";
  await nextTick();
  if (sequence !== opened || dialog.value !== target || !target.isConnected || document.visibilityState !== "visible") return;
  target.showModal();
  if (!mail.image) await acknowledge(mail, token, sequence);
}

/** An image counts as read only after the explicitly opened preview has decoded successfully. */
async function imageReady(id: string) {
  if (selected.value?.id === id && dialog.value?.open && document.visibilityState === "visible") {
    await acknowledge(selected.value, credential.value, opened);
  }
}

/** Persist a single visible detail's read state and its authenticated acknowledgement. */
async function acknowledge(mail: InboxMail, token: string | undefined, sequence: number) {
  void markMailRead(mail.id).then(() => emit("changed")).catch(() => {
    if (sequence === opened) receiptError.value = "本机已读状态保存失败，请重新打开此留言。";
  });
  try {
    if (mail.eventId) {
      if (!token || token !== credential.value) throw new Error("Desktop account unavailable");
      await acknowledgeInboxMessage(mail.eventId, token);
    }
  } catch {
    if (sequence === opened) receiptError.value = "未能发送已读回执，可关闭后重新打开此留言。";
  }
}

/** Display the local arrival time with enough context for today's list. */
function formatTime(at: number) {
  return new Date(at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

onBeforeUnmount(() => {
  closeDetail();
  dialog.value?.close();
});
</script>

<template>
  <ul class="mail-list" aria-label="留言列表">
    <li v-for="item in mails" :key="item.id" :class="{ unread: !item.read }">
      <button type="button" @click="openDetail(item.id)">
        <span class="mail-icon" aria-hidden="true"><Image v-if="item.image" :size="18" /><Mail v-else :size="18" /></span>
        <span class="mail-summary">
          <span class="mail-label">{{ item.image ? (item.read ? '打开图片' : '打开未读图片') : (item.read ? '打开留言' : '打开未读留言') }}</span>
          <time :datetime="new Date(item.at).toISOString()">{{ formatTime(item.at) }}</time>
        </span>
        <ChevronRight class="mail-arrow" :size="16" aria-hidden="true" />
      </button>
    </li>
  </ul>
  <dialog ref="dialog" class="mail-detail" :class="{ 'has-image': selected?.image }" aria-labelledby="mail-detail-title" @close="closeDetail">
    <header class="detail-header">
      <span class="detail-icon" aria-hidden="true"><Mail :size="22" /></span>
      <div class="detail-heading">
        <h2 id="mail-detail-title">留言详情</h2>
        <time v-if="selected" :datetime="new Date(selected.at).toISOString()">{{ formatTime(selected.at) }}</time>
      </div>
      <form method="dialog"><button type="submit" class="close-detail" title="关闭" aria-label="关闭" autofocus><X :size="18" aria-hidden="true" /></button></form>
    </header>
    <div class="detail-body">
      <p v-if="selected?.text" class="detail-text">{{ selected.text }}</p>
      <InboxImagePreview v-if="selected?.image" :key="selected.id" :mail="selected" @ready="imageReady" @changed="emit('changed')" />
      <p v-if="receiptError" class="receipt-error" role="status">{{ receiptError }}</p>
    </div>
  </dialog>
</template>

<style scoped>
.mail-list { list-style: none; padding: 0; margin: 0; }
.mail-list li { border-bottom: 1px solid var(--line, #eeebee); }
button { color: inherit; font: inherit; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--accent, #b94c6d); outline-offset: 3px; }
.mail-list button { display: flex; align-items: center; width: 100%; min-height: 72px; gap: 12px; padding: 12px 8px; border: 0; background: transparent; text-align: left; }
.mail-list button:hover { background: #fff5f7; }
.mail-icon { display: grid; place-items: center; flex: 0 0 36px; height: 36px; border-radius: 8px; color: #88747e; background: #f6f1f4; }
.unread .mail-icon { color: var(--accent, #b94c6d); background: #fbeaf1; }
.mail-summary { display: grid; gap: 5px; flex: 1; min-width: 0; }
.mail-label { color: var(--ink, #3e3a44); font-size: 13px; overflow-wrap: anywhere; }
.mail-list time { color: #7f707c; font-size: 11px; }
.mail-list .unread .mail-label { font-weight: 600; }
.mail-arrow { flex-shrink: 0; color: #a08c98; }
.mail-detail { box-sizing: border-box; width: min(480px, calc(100% - 32px)); max-height: calc(100% - 40px); margin: auto; padding: 0; overflow: hidden; border: 1px solid #eddee7; border-top: 3px solid #c988a2; border-radius: 8px; color: var(--ink, #3e3a44); background: #fffcfd; box-shadow: 0 20px 64px #49354226; font: inherit; }
.mail-detail[open] { display: flex; flex-direction: column; }
.mail-detail.has-image { width: min(560px, calc(100% - 32px)); }
.mail-detail::backdrop { background: #3e354670; }
.detail-header { display: flex; align-items: center; gap: 12px; flex-shrink: 0; padding: 20px 24px; border-bottom: 1px solid #f0e5eb; background: #fff5f8; }
.detail-icon { display: grid; place-items: center; flex: 0 0 42px; height: 42px; color: var(--accent, #b94c6d); }
.detail-heading { display: grid; gap: 5px; flex: 1; min-width: 0; }
h2 { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.5; }
.detail-heading time { color: #7f707c; font-size: 12px; line-height: 1.5; }
form { margin: 0; }
.close-detail { display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 6px; color: #806573; background: transparent; }
.close-detail:hover { background: #f5e1e9; }
.detail-body { min-height: 136px; padding: 24px 28px 28px; overflow-y: auto; overscroll-behavior: contain; }
.detail-text { margin: 0; font-size: 15px; line-height: 1.9; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.receipt-error { margin: 16px 0 0; color: #b34a62; font-size: 12px; line-height: 1.6; }
@media (max-width: 420px) {
  .detail-header { padding: 16px; gap: 8px; }
  .detail-icon { flex-basis: 32px; }
  .detail-body { padding: 20px 16px; }
}
</style>
