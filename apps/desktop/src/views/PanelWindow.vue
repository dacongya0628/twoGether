<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { disable as disableAutostart, enable as enableAutostart, isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart";
import { ACTIONS, type ActionId } from "../character/animations";
import { ensureInboxCode, loadPetState, savePetState } from "../desktop/storage";
import {
  emitAction,
  emitAlwaysOnTop,
  emitClickThrough,
  emitFps,
  emitInboxMail,
  emitReminders,
  emitScale,
  onInboxMail,
} from "../desktop/events";
import { setPetVisible } from "../desktop/window";
import { createInboxCode } from "../desktop/inbox";
import { apiRequest } from "../api/client";
import { clearMails, loadMails, type InboxMail } from "../desktop/inbox-mail";
import {
  clampInterval,
  createReminderId,
  DEFAULT_REMINDERS,
  normalizeReminders,
  type ReminderSettings,
} from "../desktop/reminders";
import logoUrl from "../assets/logo/logo.png";
import donateWechatUrl from "../assets/donate/wx.jpg";
import donateAlipayUrl from "../assets/donate/zfb.jpg";

const scale = ref(1);
const fps = ref(12);
const clickThrough = ref(false);
const alwaysOnTop = ref(true);
const autoStart = ref(false);
const petVisible = ref(true);
const inboxCode = ref("");
const ownerName = ref("");
const copied = ref(false);
const reminders = ref<ReminderSettings>(normalizeReminders(DEFAULT_REMINDERS));
const customDraft = ref("");
const customInterval = ref(60);
const scheduledDraft = ref("");
const scheduledAt = ref("");
const scheduledError = ref("");
const mails = ref<InboxMail[]>([]);
const statistics = ref<{ downloads: number; installs: number } | null>(null);
const feedbackText = ref("");
const feedbackStatus = ref("");
const feedbackBusy = ref(false);
const feedbackError = ref(false);
let unlistenMail: (() => void) | undefined;

const sayPageBase = import.meta.env.VITE_SAY_PAGE_URL ?? "http://127.0.0.1:5926";
const shareUrl = computed(() => {
  const base = sayPageBase.replace(/\/$/, "");
  const params = new URLSearchParams({ code: inboxCode.value });
  const name = ownerName.value.trim();
  if (name) params.set("name", name);
  return `${base}/?${params.toString()}`;
});

async function refreshMails() {
  mails.value = await loadMails();
}

/** Load the public counts without blocking panel settings. */
async function refreshStatistics() {
  try {
    statistics.value = await apiRequest<{ downloads: number; installs: number }>("/statistics");
  } catch {
    statistics.value = null;
  }
}

function formatMailTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function onClearMails() {
  await clearMails();
  mails.value = [];
  await emitInboxMail(0);
}

onMounted(async () => {
  void refreshStatistics();
  const state = await loadPetState();
  scale.value = Math.min(1, Math.max(0.1, state.scale || 1));
  fps.value = state.fps ?? 12;
  clickThrough.value = state.clickThrough;
  alwaysOnTop.value = state.alwaysOnTop ?? true;
  ownerName.value = state.ownerName ?? "";
  reminders.value = normalizeReminders(state.reminders);
  inboxCode.value = await ensureInboxCode(createInboxCode);
  await refreshMails();
  unlistenMail = await onInboxMail(() => {
    void refreshMails();
  });
  try {
    autoStart.value = await isAutostartEnabled();
  } catch {
    autoStart.value = false;
  }
});

onUnmounted(() => {
  unlistenMail?.();
});

async function onOwnerNameChange() {
  const name = ownerName.value.trim().slice(0, 20);
  ownerName.value = name;
  await savePetState({ ownerName: name });
}

async function triggerAction(actionId: ActionId) {
  await emitAction(actionId);
}

async function onScaleChange() {
  const next = Math.min(1, Math.max(0.1, Number(scale.value) || 1));
  scale.value = next;
  await emitScale(next);
  await savePetState({ scale: next });
}

async function onFpsChange() {
  const next = Math.min(30, Math.max(4, Math.round(Number(fps.value) || 12)));
  fps.value = next;
  await emitFps(next);
  await savePetState({ fps: next });
}

async function onClickThroughChange() {
  await emitClickThrough(clickThrough.value);
  await savePetState({ clickThrough: clickThrough.value });
}

async function onAlwaysOnTopChange() {
  await emitAlwaysOnTop(alwaysOnTop.value);
  await savePetState({ alwaysOnTop: alwaysOnTop.value });
}

async function onAutoStartChange() {
  try {
    if (autoStart.value) await enableAutostart();
    else await disableAutostart();
  } catch {
    autoStart.value = await isAutostartEnabled().catch(() => false);
  }
}

async function persistReminders() {
  const next = normalizeReminders(reminders.value);
  reminders.value = next;
  await savePetState({ reminders: next });
  await emitReminders(next);
}

async function addCustomReminder() {
  const text = customDraft.value.trim().slice(0, 40);
  if (!text) return;
  reminders.value.customs.push({
    id: createReminderId(),
    text,
    enabled: true,
    intervalMin: clampInterval(customInterval.value),
  });
  customDraft.value = "";
  await persistReminders();
}

async function removeCustomReminder(id: string) {
  reminders.value.customs = reminders.value.customs.filter((item) => item.id !== id);
  await persistReminders();
}

/** Add a one-time reminder only for a future local date and time. */
async function addScheduledReminder() {
  const text = scheduledDraft.value.trim().slice(0, 40);
  const at = Date.parse(scheduledAt.value);
  if (!text || !Number.isFinite(at) || at <= Date.now()) {
    scheduledError.value = "请输入提醒内容和未来的日期时间";
    return;
  }
  reminders.value.scheduled.push({
    id: createReminderId(),
    text,
    enabled: true,
    at: new Date(at).toISOString(),
  });
  scheduledDraft.value = "";
  scheduledAt.value = "";
  scheduledError.value = "";
  await persistReminders();
}

/** Remove a scheduled reminder from local settings. */
async function removeScheduledReminder(id: string) {
  reminders.value.scheduled = reminders.value.scheduled.filter((item) => item.id !== id);
  await persistReminders();
}

/** Submit panel feedback through the server mail endpoint. */
async function sendFeedback() {
  const text = feedbackText.value.trim();
  if (!text || feedbackBusy.value) return;
  feedbackBusy.value = true;
  feedbackStatus.value = "";
  try {
    await apiRequest("/feedback", { method: "POST", body: { text, source: "desktop" } });
    feedbackText.value = "";
    feedbackError.value = false;
    feedbackStatus.value = "反馈已发送，谢谢你！";
  } catch (error) {
    feedbackError.value = true;
    feedbackStatus.value = error instanceof Error ? error.message : "发送失败，请稍后重试";
  } finally {
    feedbackBusy.value = false;
  }
}

async function togglePetVisible() {
  petVisible.value = !petVisible.value;
  await setPetVisible(petVisible.value);
}

async function copyShareUrl() {
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    copied.value = true;
    window.setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    // ignore clipboard failures
  }
}
</script>

<template>
  <main class="panel">
    <div class="bg-blob blob-a" aria-hidden="true" />
    <div class="bg-blob blob-b" aria-hidden="true" />

    <header class="brand">
      <img class="logo" :src="logoUrl" alt="TwoGether" />
      <div class="brand-text">
        <h1>控制面板</h1>
        <p>和小家伙待在一起</p>
        <p class="statistics">下载 {{ statistics?.downloads ?? "—" }} 次 · 安装 {{ statistics?.installs ?? "—" }} 次</p>
      </div>
    </header>

    <div class="board">
      <div class="col">
        <section class="card">
          <h2><span class="dot">✦</span> 留言入口</h2>
          <p class="hint">把链接发给朋友，他们说的话会冒在桌宠头顶～</p>

          <label class="field">
            <span class="label">主人名字</span>
            <input
              v-model="ownerName"
              type="text"
              maxlength="20"
              placeholder="例如：小聪"
              @change="onOwnerNameChange"
            />
          </label>

          <div class="code-chip">
            <span class="label">收件码</span>
            <strong>{{ inboxCode || "——" }}</strong>
          </div>

          <div class="share">
            <input class="share-input" :value="shareUrl" readonly />
            <button type="button" class="btn soft" @click="copyShareUrl">
              {{ copied ? "已复制 ✓" : "复制链接" }}
            </button>
          </div>
        </section>

        <section class="card">
          <h2><span class="dot">✦</span> 角色动作</h2>
          <div class="actions">
            <button
              v-for="item in ACTIONS"
              :key="item.actionId"
              type="button"
              class="btn action"
              @click="triggerAction(item.actionId)"
            >
              {{ item.label }}
            </button>
          </div>
          <p class="hint">也可以点桌宠身边的小圆球选动作哦</p>
        </section>

        <section class="card">
          <h2><span class="dot">✦</span> 桌面设置</h2>

          <label class="slider-row">
            <span class="label">角色大小</span>
            <input
              v-model.number="scale"
              type="range"
              min="0.1"
              max="1"
              step="0.05"
              @change="onScaleChange"
            />
            <em>{{ scale.toFixed(2) }}</em>
          </label>

          <label class="slider-row">
            <span class="label">动画帧频</span>
            <input
              v-model.number="fps"
              type="range"
              min="4"
              max="30"
              step="1"
              @change="onFpsChange"
            />
            <em>{{ fps }}fps</em>
          </label>

          <div class="toggle-grid">
            <label class="toggle-row">
              <span class="label">鼠标穿透</span>
              <input
                v-model="clickThrough"
                class="toggle"
                type="checkbox"
                @change="onClickThroughChange"
              />
            </label>

            <label class="toggle-row">
              <span class="label">窗口置顶</span>
              <input
                v-model="alwaysOnTop"
                class="toggle"
                type="checkbox"
                @change="onAlwaysOnTopChange"
              />
            </label>

            <label class="toggle-row">
              <span class="label">开机自启</span>
              <input
                v-model="autoStart"
                class="toggle"
                type="checkbox"
                @change="onAutoStartChange"
              />
            </label>
          </div>

          <button type="button" class="btn ghost" @click="togglePetVisible">
            {{ petVisible ? "先把角色藏起来" : "把角色叫出来" }}
          </button>
        </section>
      </div>

      <div class="col">
        <section class="card mail-card">
          <h2><span class="dot">✦</span> 留言记录</h2>
          <p class="hint">朋友发来的话都会留在这里，可随时回看</p>
          <div v-if="mails.length === 0" class="mail-empty">还没有留言哦</div>
          <ul v-else class="mail-list">
            <li v-for="item in mails" :key="item.id" :class="{ unread: !item.read }">
              <div class="mail-meta">
                <span>{{ formatMailTime(item.at) }}</span>
                <em v-if="!item.read">未读</em>
              </div>
              <p>{{ item.text }}</p>
            </li>
          </ul>
          <button
            v-if="mails.length > 0"
            type="button"
            class="btn ghost"
            @click="onClearMails"
          >
            清空留言记录
          </button>
        </section>

        <section class="card">
          <h2><span class="dot">✦</span> 贴心提醒</h2>
          <p class="hint">到点会提醒你；气泡和系统通知可分开开/关</p>

          <div class="toggle-grid">
            <label class="toggle-row">
              <span class="label">角色气泡</span>
              <input
                v-model="reminders.notifyBubble"
                class="toggle"
                type="checkbox"
                @change="persistReminders"
              />
            </label>
            <label class="toggle-row">
              <span class="label">系统通知</span>
              <input
                v-model="reminders.notifySystem"
                class="toggle"
                type="checkbox"
                @change="persistReminders"
              />
            </label>
          </div>

          <div
            v-for="preset in reminders.presets"
            :key="preset.id"
            class="remind-row"
          >
            <label class="remind-enable">
              <input
                v-model="preset.enabled"
                class="toggle"
                type="checkbox"
                @change="persistReminders"
              />
              <span>{{ preset.label }}</span>
            </label>
            <label class="remind-interval">
              每
              <input
                v-model.number="preset.intervalMin"
                type="number"
                min="1"
                max="240"
                @change="persistReminders"
              />
              分钟
            </label>
          </div>

          <div class="custom-box">
            <span class="label">自定义提醒</span>
            <div class="custom-add">
              <input
                v-model="customDraft"
                type="text"
                maxlength="40"
                placeholder="提醒文案，例如：该吃药啦"
              />
              <input
                v-model.number="customInterval"
                class="mins"
                type="number"
                min="1"
                max="240"
                title="间隔分钟"
              />
              <button type="button" class="btn soft" @click="addCustomReminder">添加</button>
            </div>

            <div
              v-for="item in reminders.customs"
              :key="item.id"
              class="remind-row"
            >
              <label class="remind-enable">
                <input
                  v-model="item.enabled"
                  class="toggle"
                  type="checkbox"
                  @change="persistReminders"
                />
                <span>{{ item.text }}</span>
              </label>
              <label class="remind-interval">
                每
                <input
                  v-model.number="item.intervalMin"
                  type="number"
                  min="1"
                  max="240"
                  @change="persistReminders"
                />
                分钟
                <button type="button" class="linkish" @click="removeCustomReminder(item.id)">
                  删除
                </button>
              </label>
            </div>
          </div>

          <div class="custom-box">
            <span class="label">指定时间提醒（仅一次）</span>
            <div class="scheduled-add">
              <input
                v-model="scheduledDraft"
                type="text"
                maxlength="40"
                placeholder="提醒内容"
                aria-label="提醒内容"
              />
              <input
                v-model="scheduledAt"
                type="datetime-local"
                aria-label="提醒日期时间"
              />
              <button type="button" class="btn soft" @click="addScheduledReminder">添加</button>
            </div>
            <p v-if="scheduledError" class="hint" role="alert">{{ scheduledError }}</p>
            <div v-for="item in reminders.scheduled" :key="item.id" class="remind-row">
              <label class="remind-enable">
                <input
                  v-model="item.enabled"
                  class="toggle"
                  type="checkbox"
                  :disabled="Date.parse(item.at) <= Date.now()"
                  @change="persistReminders"
                />
                <span>{{ item.text }}</span>
              </label>
              <span class="remind-interval">
                {{ new Date(item.at).toLocaleString() }}
                <span v-if="Date.parse(item.at) <= Date.now()">已过期</span>
                <button type="button" class="linkish" @click="removeScheduledReminder(item.id)">
                  删除
                </button>
              </span>
            </div>
          </div>
        </section>

        <section class="card">
          <h2><span class="dot">✦</span> 意见反馈</h2>
          <form @submit.prevent="sendFeedback">
            <label class="field">
              <span class="label">想告诉我们的事</span>
              <textarea v-model="feedbackText" maxlength="1000" required placeholder="遇到的问题或建议"></textarea>
            </label>
            <button type="submit" class="btn soft" :disabled="feedbackBusy">
              {{ feedbackBusy ? "发送中…" : "发送反馈" }}
            </button>
            <p v-if="feedbackStatus" class="hint" :class="{ 'feedback-error': feedbackError }" role="status">
              {{ feedbackStatus }}
            </p>
          </form>
        </section>
      </div>
    </div>

    <section class="donate-card">
      <div class="donate-head">
        <span class="donate-emoji" aria-hidden="true">🧋</span>
        <div>
          <h2>请喝杯奶茶</h2>
          <p>TwoGether 免费开放使用。如果这个小桌宠让你觉得有趣，欢迎随意支持一下～</p>
        </div>
      </div>
      <div class="donate-tips">
        <span>推荐给朋友</span>
        <span>扫码请杯奶茶</span>
      </div>
      <div class="donate-grid">
        <figure class="donate-item wx">
          <div class="donate-qr">
            <img :src="donateWechatUrl" alt="微信收款码" />
          </div>
          <figcaption>微信支付</figcaption>
        </figure>
        <figure class="donate-item zfb">
          <div class="donate-qr">
            <img :src="donateAlipayUrl" alt="支付宝收款码" />
          </div>
          <figcaption>支付宝</figcaption>
        </figure>
      </div>
    </section>

    <footer>
      <p>单击出动作球 · 拖动移动 · 双击/右键打开本面板</p>
    </footer>
  </main>
</template>

<style scoped>
@import url("https://fonts.googleapis.com/css2?family=Nunito:wght@600;800&family=ZCOOL+KuaiLe&display=swap");

.panel {
  --sky: #6eb6f0;
  --sky-deep: #3f92d8;
  --cream: #fff6e8;
  --blush: #ffc2d1;
  --ink: #4a3428;
  --muted: #8a7366;
  --card: rgba(255, 255, 255, 0.82);
  --line: rgba(110, 182, 240, 0.35);

  position: relative;
  isolation: isolate;
  overflow-x: hidden;
  overflow-y: visible;
  min-height: 100%;
  height: auto;
  padding: 14px 14px 28px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  color: var(--ink);
  background:
    radial-gradient(circle at 12% 18%, rgba(255, 194, 209, 0.45), transparent 42%),
    radial-gradient(circle at 88% 8%, rgba(255, 236, 170, 0.55), transparent 36%),
    linear-gradient(165deg, #dff1ff 0%, #f7fbff 42%, #fff3e9 100%);
  font-family: "Nunito", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.bg-blob {
  position: absolute;
  z-index: -1;
  border-radius: 50%;
  filter: blur(8px);
  pointer-events: none;
}

.blob-a {
  width: 180px;
  height: 180px;
  left: -48px;
  bottom: 12%;
  background: rgba(110, 182, 240, 0.22);
  animation: floaty 7s ease-in-out infinite;
}

.blob-b {
  width: 140px;
  height: 140px;
  right: -36px;
  top: 38%;
  background: rgba(255, 194, 209, 0.28);
  animation: floaty 8.5s ease-in-out infinite reverse;
}

@keyframes floaty {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-10px);
  }
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.72);
  border: 2px solid var(--line);
  box-shadow: 0 8px 18px rgba(90, 140, 190, 0.08);
}

.board {
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  align-items: start;
}

.col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.logo {
  width: 72px;
  height: auto;
  flex: 0 0 auto;
  filter: drop-shadow(0 4px 8px rgba(63, 146, 216, 0.18));
}

.brand-text h1 {
  margin: 0;
  font-family: "ZCOOL KuaiLe", "Nunito", "Microsoft YaHei", sans-serif;
  font-size: 22px;
  font-weight: 400;
  color: var(--sky-deep);
  line-height: 1.2;
}

.brand-text p {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.03em;
}

.card {
  margin: 0;
  padding: 14px 14px 16px;
  border-radius: 18px;
  background: var(--card);
  border: 2px solid var(--line);
  box-shadow: 0 10px 24px rgba(90, 140, 190, 0.1);
  backdrop-filter: blur(8px);
}

.mail-card {
  display: flex;
  flex-direction: column;
}

h2 {
  margin: 0 0 8px;
  font-family: "ZCOOL KuaiLe", "Nunito", "Microsoft YaHei", sans-serif;
  font-size: 20px;
  font-weight: 400;
  color: var(--sky-deep);
  display: flex;
  align-items: center;
  gap: 8px;
}

.dot {
  color: #f0c84a;
  font-size: 14px;
}

.hint,
footer p {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.label {
  display: block;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 800;
  color: var(--muted);
  letter-spacing: 0.04em;
}

.field {
  display: block;
  margin-top: 12px;
}

.field input,
.field textarea,
.share-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 2px solid #d7ebfa;
  border-radius: 14px;
  padding: 11px 14px;
  font-size: 14px;
  color: var(--ink);
  background: #fff;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.field input:focus,
.field textarea:focus,
.share-input:focus {
  border-color: var(--sky);
  box-shadow: 0 0 0 3px rgba(110, 182, 240, 0.2);
}

.field textarea {
  min-height: 88px;
  resize: vertical;
  font: inherit;
}

.feedback-error {
  color: #bf4b61;
}

.code-chip {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 16px;
  background: linear-gradient(135deg, #fff8e8, #eef7ff);
  border: 2px dashed #f0c84a;
}

.code-chip strong {
  display: block;
  margin-top: 2px;
  font-size: 22px;
  letter-spacing: 0.18em;
  color: var(--sky-deep);
  font-family: "Nunito", sans-serif;
}

.share {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  margin-top: 12px;
  min-width: 0;
}

.actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 4px;
}

.btn {
  border: 0;
  border-radius: 999px;
  padding: 10px 16px;
  font-size: 14px;
  font-weight: 800;
  cursor: pointer;
  transition: transform 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;
}

.btn:hover {
  transform: translateY(-1px);
}

.btn:active {
  transform: translateY(0);
}

.btn.action {
  background: linear-gradient(180deg, #7fc0f5 0%, var(--sky-deep) 100%);
  color: #fff;
  box-shadow: 0 6px 0 #2f74b5;
}

.btn.action:hover {
  box-shadow: 0 7px 0 #2f74b5;
}

.btn.soft {
  background: linear-gradient(180deg, #ffe08a 0%, #f0c84a 100%);
  color: #5c4018;
  box-shadow: 0 5px 0 #d4a82e;
}

.btn.ghost {
  width: 100%;
  margin-top: 8px;
  background: #fff;
  color: var(--sky-deep);
  border: 2px solid #cfe7fb;
  box-shadow: 0 4px 0 #b7d7ef;
}

.slider-row {
  display: grid;
  grid-template-columns: 72px 1fr 48px;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.slider-row .label {
  margin: 0;
}

.slider-row em {
  font-style: normal;
  text-align: right;
  font-size: 12px;
  font-weight: 800;
  color: var(--sky-deep);
}

.slider-row input[type="range"] {
  width: 100%;
  accent-color: var(--sky);
}

.toggle-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 12px;
  margin: 4px 0 8px;
}

.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0;
  padding: 8px 10px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.65);
  border: 1px solid #d7ebfa;
}

.toggle-row .label {
  margin: 0;
}

.toggle {
  width: 18px;
  height: 18px;
  accent-color: var(--sky);
}

.donate-card {
  margin-top: 12px;
  padding: 16px;
  border-radius: 20px;
  background:
    radial-gradient(circle at 12% 18%, rgba(255, 194, 209, 0.35), transparent 46%),
    linear-gradient(160deg, #fff8ef 0%, #fff3e4 55%, #eef7ff 100%);
  border: 2px solid rgba(240, 200, 74, 0.45);
  box-shadow: 0 10px 24px rgba(196, 150, 90, 0.1);
}

.donate-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.donate-emoji {
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.85);
  border: 2px solid rgba(240, 200, 74, 0.55);
  font-size: 22px;
  box-shadow: 0 4px 0 rgba(212, 168, 46, 0.25);
}

.donate-head h2 {
  margin: 0;
  font-family: "ZCOOL KuaiLe", "Nunito", "Microsoft YaHei", sans-serif;
  font-size: 20px;
  font-weight: 400;
  color: #c47a2c;
}

.donate-head p {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.55;
}

.donate-tips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.donate-tips span {
  display: inline-flex;
  align-items: center;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid rgba(240, 200, 74, 0.4);
  color: #9a6a32;
  font-size: 12px;
  font-weight: 800;
}

.donate-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 14px;
}

.donate-item {
  margin: 0;
  padding: 12px 10px 10px;
  text-align: center;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.95);
  box-shadow: 0 6px 14px rgba(90, 140, 190, 0.08);
}

.donate-qr {
  width: min(100%, 148px);
  margin: 0 auto;
  padding: 8px;
  border-radius: 14px;
  background: #fff;
  border: 2px solid #ece3d4;
}

.donate-item.wx .donate-qr {
  border-color: rgba(41, 185, 69, 0.35);
}

.donate-item.zfb .donate-qr {
  border-color: rgba(22, 119, 255, 0.35);
}

.donate-qr img {
  display: block;
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: cover;
  border-radius: 8px;
}

.donate-item figcaption {
  margin-top: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 72px;
  padding: 4px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 800;
}

.donate-item.wx figcaption {
  color: #1f8f3a;
  background: rgba(41, 185, 69, 0.12);
}

.donate-item.zfb figcaption {
  color: #1769d4;
  background: rgba(22, 119, 255, 0.12);
}

footer {
  flex: 0 0 auto;
  margin-top: 16px;
  padding-bottom: 4px;
  text-align: center;
}

.remind-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.7);
  border: 1px solid #d7ebfa;
}

.remind-enable {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 800;
}

.remind-interval {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}

.remind-interval input[type="number"],
.custom-add .mins {
  width: 64px;
  border: 2px solid #d7ebfa;
  border-radius: 10px;
  padding: 6px 8px;
  font-size: 13px;
  color: var(--ink);
  background: #fff;
}

.custom-box {
  margin-top: 14px;
}

.custom-add {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 64px auto;
  gap: 8px;
  margin-top: 6px;
  min-width: 0;
}

.custom-add input[type="text"] {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 2px solid #d7ebfa;
  border-radius: 14px;
  padding: 10px 12px;
  font-size: 13px;
  color: var(--ink);
  background: #fff;
}

.scheduled-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}

.scheduled-add input {
  min-width: 0;
  border: 2px solid #d7ebfa;
  border-radius: 10px;
  padding: 8px;
  color: var(--ink);
  background: #fff;
}

.scheduled-add input[type="text"] {
  flex: 1 1 160px;
}

.linkish {
  border: 0;
  background: transparent;
  color: #d36b7d;
  cursor: pointer;
  font-size: 12px;
  font-weight: 800;
  padding: 0 4px;
}

.mail-empty {
  margin-top: 10px;
  padding: 16px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.65);
}

.mail-list {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  max-height: 320px;
  overflow: auto;
  display: grid;
  gap: 8px;
}

.mail-list li {
  padding: 10px 12px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid #d7ebfa;
}

.mail-list li.unread {
  border-color: #f0c84a;
  background: linear-gradient(135deg, #fff8e8, #eef7ff);
}

.mail-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--muted);
}

.mail-meta em {
  font-style: normal;
  color: #d36b7d;
  font-weight: 800;
}

.mail-list p {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  word-break: break-word;
}

@media (max-width: 700px) {
  .board {
    grid-template-columns: 1fr;
  }

  .toggle-grid {
    grid-template-columns: 1fr;
  }

  .actions {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
