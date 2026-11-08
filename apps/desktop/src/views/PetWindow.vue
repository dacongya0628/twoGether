<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import CharacterView from "../character/CharacterView.vue";
import { ACTIONS, getAction, type ActionId } from "../character/animations";
import {
  getWindowPosition,
  openPanelWindow,
  setAlwaysOnTop,
  setClickThrough,
  setPetHitRegions,
  setWindowPosition,
  startWindowDrag,
} from "../desktop/window";
import { ensureInboxCode, ensureInstallId, loadPetState, savePetState } from "../desktop/storage";
import { apiRequest } from "../api/client";
import {
  emitInboxMail,
  onAction,
  onAlwaysOnTop,
  onClickThrough,
  onFps,
  onInboxMail,
  onReminders,
  onScale,
} from "../desktop/events";
import { createInboxCode, subscribeInbox } from "../desktop/inbox";
import {
  addMail,
  countTodayMails,
  markAllRead,
} from "../desktop/inbox-mail";
import { ReminderRunner } from "../desktop/reminder-runner";
import type { ReminderSettings } from "../desktop/reminders";

const action = ref<ActionId>("idle");
const scale = ref(1);
const fps = ref(12);
const menuOpen = ref(false);
const bubbleText = ref("");
const todayMailCount = ref(0);
let actionTimer: number | undefined;
let menuTimer: number | undefined;
let bubbleTimer: number | undefined;
let closeInbox: (() => void) | undefined;
let installationReported = false;
let reminderRunner: ReminderRunner | undefined;
let hitRegionObserver: MutationObserver | undefined;
const unsubscribers: Array<() => void> = [];
/** How long a bubble stays before auto-hiding. */
const BUBBLE_MS = 5000;
/** Bubble shows at most 2 lines × 15 chars so it won't cover the head. */
const BUBBLE_CHARS_PER_LINE = 15;
const BUBBLE_MAX_LINES = 2;

/** Soft-wrap and truncate for bubble preview; full text stays in panel history. */
function formatBubbleText(text: string): string {
  const chars = Array.from(text);
  const maxChars = BUBBLE_CHARS_PER_LINE * BUBBLE_MAX_LINES;
  const truncated = chars.length > maxChars;
  const visible = truncated ? chars.slice(0, maxChars - 1) : chars;
  const lines: string[] = [];
  for (let i = 0; i < visible.length; i += BUBBLE_CHARS_PER_LINE) {
    lines.push(visible.slice(i, i + BUBBLE_CHARS_PER_LINE).join(""));
  }
  if (truncated && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1]}…`;
  }
  return lines.join("\n");
}

function playAction(next: ActionId) {
  if (actionTimer) {
    window.clearTimeout(actionTimer);
    actionTimer = undefined;
  }
  action.value = next;
  menuOpen.value = false;
  const config = getAction(next);
  if (!config.loop && config.frames.length > 0) {
    const durationMs = Math.ceil((config.frames.length / Math.max(1, fps.value)) * 1000);
    actionTimer = window.setTimeout(() => {
      action.value = "idle";
    }, durationMs);
  }
}

function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuTimer) {
    window.clearTimeout(menuTimer);
    menuTimer = undefined;
  }
  if (menuOpen.value) {
    menuTimer = window.setTimeout(() => {
      menuOpen.value = false;
    }, 5000);
  }
}

function onOrbClick(actionId: ActionId, event: MouseEvent) {
  event.stopPropagation();
  playAction(actionId);
}

/** Show bubble immediately (replace current); auto-hide after a short while. */
function showBubble(text: string) {
  const next = text.trim();
  if (!next) return;
  bubbleText.value = formatBubbleText(next);
  if (bubbleTimer) window.clearTimeout(bubbleTimer);
  bubbleTimer = window.setTimeout(() => {
    bubbleText.value = "";
  }, BUBBLE_MS);
}

async function persistPosition() {
  const pos = await getWindowPosition();
  await savePetState({ x: pos.x, y: pos.y, scale: scale.value });
}

/** Keep a click on the pet distinct from moving its window. */
async function onPetPointerDown(event: PointerEvent) {
  if (await startWindowDrag(event)) {
    await persistPosition();
  } else {
    toggleMenu();
  }
}

/** Incoming web message: save mail, update badge, show latest content. */
async function onIncomingMail(text: string) {
  const { mail, totalToday } = await addMail(text);
  todayMailCount.value = totalToday;
  await emitInboxMail(totalToday);
  showBubble(mail.text);
}

/** Click envelope: open panel to browse today's mails. */
async function openEnvelope(event: MouseEvent) {
  event.stopPropagation();
  await markAllRead();
  todayMailCount.value = await countTodayMails();
  await emitInboxMail(todayMailCount.value);
  await openPanelWindow();
}

/** Report once after the inbox connection confirms the server is reachable. */
async function reportInstallation() {
  if (installationReported) return;
  try {
    const deviceId = await ensureInstallId();
    await apiRequest("/statistics/installations", {
      method: "POST",
      body: { deviceId },
    });
    installationReported = true;
  } catch {
    // Retry on the next connection or launch.
  }
}

/** Keep the native hit region aligned with the pet and visible controls. */
function updateHitRegions() {
  const ratio = window.devicePixelRatio;
  const regions = Array.from(
    document.querySelectorAll<HTMLElement>(".pet-stage .stage, .pet-stage .bubble, .pet-stage .bubble-tail, .pet-stage .envelope, .pet-stage .badge, .pet-stage .orb"),
    (element) => {
      const rect = element.getBoundingClientRect();
      const x = Math.floor(rect.left * ratio);
      const y = Math.floor(rect.top * ratio);
      return {
        x,
        y,
        width: Math.ceil(rect.right * ratio) - x,
        height: Math.ceil(rect.bottom * ratio) - y,
      };
    },
  );
  void setPetHitRegions(regions);
}

onMounted(async () => {
  hitRegionObserver = new MutationObserver(updateHitRegions);
  hitRegionObserver.observe(document.querySelector(".pet-stage")!, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  updateHitRegions();
  window.addEventListener("resize", updateHitRegions);

  const state = await loadPetState();
  scale.value = Math.min(1, Math.max(0.1, state.scale || 1));
  fps.value = state.fps ?? 12;
  await setWindowPosition(state.x, state.y);
  await setClickThrough(state.clickThrough);
  await setAlwaysOnTop(state.alwaysOnTop ?? true);
  todayMailCount.value = await countTodayMails();

  const inboxCode = await ensureInboxCode(createInboxCode);
  closeInbox = subscribeInbox(inboxCode, {
    onConnected: () => {
      void reportInstallation();
    },
    onMessage: (text) => {
      void onIncomingMail(text);
    },
    onAction: (actionId) => {
      playAction(actionId);
    },
  });

  reminderRunner = new ReminderRunner(showBubble);
  reminderRunner.restart(state.reminders);

  unsubscribers.push(await onAction(playAction));
  unsubscribers.push(
    await onScale(async (nextScale) => {
      scale.value = nextScale;
      await savePetState({ scale: nextScale });
    }),
  );
  unsubscribers.push(
    await onFps(async (nextFps) => {
      fps.value = nextFps;
      await savePetState({ fps: nextFps });
    }),
  );
  unsubscribers.push(
    await onClickThrough(async (enabled) => {
      await setClickThrough(enabled);
      await savePetState({ clickThrough: enabled });
    }),
  );
  unsubscribers.push(
    await onAlwaysOnTop(async (enabled) => {
      await setAlwaysOnTop(enabled);
      await savePetState({ alwaysOnTop: enabled });
    }),
  );
  unsubscribers.push(
    await onReminders(async (reminders: ReminderSettings) => {
      reminderRunner?.restart(reminders);
      await savePetState({ reminders });
    }),
  );
  unsubscribers.push(
    await onInboxMail((totalToday) => {
      todayMailCount.value = totalToday;
    }),
  );
});

onUnmounted(() => {
  if (actionTimer) window.clearTimeout(actionTimer);
  if (menuTimer) window.clearTimeout(menuTimer);
  if (bubbleTimer) window.clearTimeout(bubbleTimer);
  reminderRunner?.stop();
  closeInbox?.();
  hitRegionObserver?.disconnect();
  window.removeEventListener("resize", updateHitRegions);
  unsubscribers.forEach((fn) => fn());
});
</script>

<template>
  <div class="pet-root" @mousedown.self="menuOpen = false">
    <div class="pet-stage" :style="{ transform: `scale(${scale})` }">
      <div v-if="bubbleText" class="bubble">{{ bubbleText }}<span class="bubble-tail" aria-hidden="true"></span></div>

      <button
        v-if="todayMailCount > 0"
        type="button"
        class="envelope"
        title="打开留言记录"
        @mousedown.stop
        @click="openEnvelope"
      >
        <span class="envelope-icon">✉</span>
        <span class="badge">{{ todayMailCount > 99 ? "99+" : todayMailCount }}</span>
      </button>

      <div v-if="menuOpen" class="orb-layer">
        <button
          v-for="item in ACTIONS"
          :key="item.actionId"
          type="button"
          class="orb"
          :class="{ active: action === item.actionId }"
          :title="item.label"
          @mousedown.stop
          @click="onOrbClick(item.actionId, $event)"
        >
          <span>{{ item.label.slice(0, 2) }}</span>
        </button>
      </div>

      <CharacterView
        :action="action"
        :fps="fps"
        @drag-start="onPetPointerDown"
        @open-panel="openPanelWindow"
      />
    </div>
  </div>
</template>

<style scoped>
.pet-root {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  display: grid;
  place-items: end center;
  background: transparent;
}

.pet-stage {
  position: relative;
  display: grid;
  place-items: end center;
  transform-origin: center bottom;
  /* Wide enough so a 15-char bubble is not clipped. */
  min-width: 280px;
}

.bubble {
  position: absolute;
  left: 50%;
  top: 0;
  transform: translate(-50%, -88px);
  z-index: 6;
  /* Width follows JS 15-char lines; do not max-width or CSS will re-wrap. */
  width: max-content;
  max-width: none;
  padding: 10px 12px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.96);
  color: #1f2a37;
  font-size: 14px;
  line-height: 1.45;
  text-align: center;
  white-space: pre-line;
  word-break: keep-all;
  overflow-wrap: normal;
  box-shadow: 0 6px 18px rgba(20, 40, 80, 0.22);
  pointer-events: none;
  box-sizing: border-box;
}

.bubble-tail {
  position: absolute;
  left: 50%;
  bottom: -7px;
  width: 12px;
  height: 12px;
  margin-left: -6px;
  background: rgba(255, 255, 255, 0.96);
  transform: rotate(45deg);
  box-shadow: 2px 2px 4px rgba(20, 40, 80, 0.08);
}

/* Fixed row above head — same Y, evenly spaced, no overlap on body. */
.orb-layer {
  position: absolute;
  left: 50%;
  top: 0;
  transform: translate(-50%, -56px);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 5;
  pointer-events: none;
}

.orb {
  pointer-events: auto;
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 50%;
  background: rgba(47, 111, 237, 0.92);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(20, 40, 80, 0.28);
  display: grid;
  place-items: center;
}

.orb:hover {
  background: #245bd0;
}

.orb.active {
  background: #1f4fb8;
  box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.75), 0 4px 14px rgba(20, 40, 80, 0.28);
}

.orb span {
  pointer-events: none;
  line-height: 1;
}

.envelope {
  position: absolute;
  right: -8px;
  top: 28%;
  z-index: 7;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 14px;
  background: linear-gradient(180deg, #fff7e4 0%, #ffe08a 100%);
  color: #5c4018;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(80, 60, 20, 0.22);
  display: grid;
  place-items: center;
}

.envelope-icon {
  font-size: 22px;
  line-height: 1;
  pointer-events: none;
}

.badge {
  position: absolute;
  top: -6px;
  right: -6px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #ff5b7a;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  line-height: 18px;
  text-align: center;
  box-shadow: 0 2px 6px rgba(180, 40, 70, 0.35);
  pointer-events: none;
}
</style>
