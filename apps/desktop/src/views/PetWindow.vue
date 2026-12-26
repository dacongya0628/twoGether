<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import CharacterView from "../character/CharacterView.vue";
import { DISPLAY_HEIGHT, PLAYBACK_SPEED_DEFAULT, getAction, getActions, getCharacters, getDefaultAction, contentRevision, type ActionId, type CharacterId } from "../character/animations";
import { contentNotice, contentProgress, ensureAction, restoreContent, subscribeContent, syncContent } from "../character/content";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  getWindowPlacement,
  openPanelWindow,
  placePetAtStartup,
  setAlwaysOnTop,
  setClickThrough,
  setPetHitRegions,
  setPetWindowScale,
  setWindowPosition,
  startWindowDrag,
} from "../desktop/window";
import { ensureInboxCode, ensureInstallId, loadPetState, savePetState, type PetWindowState } from "../desktop/storage";
import { apiRequest } from "../api/client";
import { syncApplicationResults } from "../desktop/application-results";
import { connectDesktopUser, startDesktopPresence } from "../desktop/user";
import { EVENT_INBOX_LIST, EVENT_INBOX_RETRY, useInboxCredential, useOwnedInbox, useOwnedInboxStream } from "../desktop/owned-inbox";
import {
  emitInboxMail,
  EVENT_OWNER_NAME,
  onAction,
  onAlwaysOnTop,
  onCharacter,
  onClickThrough,
  onInboxMail,
  onPlaybackSpeed,
  onReminders,
  onScale,
} from "../desktop/events";
import { createInboxCode, subscribeInbox } from "../desktop/inbox";
import { floatInboxImage } from "../desktop/inbox-images";
import {
  addMail,
  countTodayMails,
  type InboxImage,
} from "../desktop/inbox-mail";
import { ReminderRunner } from "../desktop/reminder-runner";
import type { ReminderSettings } from "../desktop/reminders";
import { HolidayGreetingRunner, fetchHolidayRemote } from "../desktop/holiday-runner";
import type { HolidayGreetingRemote } from "../desktop/holidays";
import { checkForUpdate, publishUpdateProgress, EVENT_UPDATE_QUERY, EVENT_UPDATE_REQUEST } from "../desktop/updater";
import { NoticeQueue, EVENT_NOTICE_QUEUE } from "../desktop/notice-queue";
import { isQuietTime, normalizeQuietHours } from "../desktop/quiet-hours";

const action = ref<ActionId>("idle");
const characterId = ref<CharacterId>("");
const onboardingComplete = ref(true);
const availableActions = computed(() => getActions(characterId.value));
const inboxReady = ref(false);
const inboxCredential = useInboxCredential();
const activeInboxCredential = computed(() => inboxReady.value ? inboxCredential.value : undefined);
const { code: ownedInboxCode, retryIssue } = useOwnedInbox(activeInboxCredential);
const inboxCharacter = computed(() => availableActions.value.length ? characterId.value : "");
useOwnedInboxStream(activeInboxCredential, ownedInboxCode, inboxCharacter, {
  onConnected: () => { void reportInstallation(); },
  onMessage: (text, eventId, image) => { void onIncomingMail(text, eventId, image); },
  onAction: (actionId) => { if (!isQuietTime(quietHours)) void playAction(actionId); },
});
const playback = ref(0);
const playOnce = ref(false);
let actionRequest = 0;
/** Last playAction that actually started rendering; finish must not override a newer pending request. */
let appliedRequest = 0;
/** Extra space above the character for bubbles, dot trails, and activity statistics. */
const PET_TOP_UI = 170;
let petHeight = DISPLAY_HEIGHT + PET_TOP_UI;
let startupPosition: Pick<PetWindowState, "x" | "y" | "physicalPosition"> | undefined;
let startupPlacement: Promise<void> | undefined;
let displayRefreshTimer: number | undefined;
let displayPlacement: Promise<void> | undefined;
let petDragging = false;
let disposed = false;
const petStage = ref<HTMLElement | null>(null);
let hitRegionTimer: number | undefined;
const scale = ref(1);
const playbackSpeed = ref(PLAYBACK_SPEED_DEFAULT);
const bubbleText = ref("");
const todayMailCount = ref(0);
const activityVisible = ref(false);
const activityStats = ref<{
  companionMs: number;
  keyPresses: number;
  mouseClicks: number;
  activeMs: number;
  idleMs: number;
  keyboardEnabled: boolean;
} | null>(null);
const activityError = ref("");
let activityTimer: number | undefined;
let activityLoading = false;
let bubbleTimer: number | undefined;
let closeInbox: (() => void) | undefined;
let closeContent: (() => void) | undefined;
let installationReported = false;
let reminderRunner: ReminderRunner | undefined;
let reminderSettings: ReminderSettings | undefined;
let holidayRunner: HolidayGreetingRunner | undefined;
let holidayRemote: HolidayGreetingRemote | null = null;
let holidayRemoteTimer: number | undefined;
let noticeTimer: number | undefined;
let quietHours = normalizeQuietHours();
const noticeQueue = new NoticeQueue(showBubble, () => {
  void emitTo("panel", EVENT_NOTICE_QUEUE, null).catch(() => {});
});
let hitRegionObserver: MutationObserver | undefined;
const unsubscribers: Array<() => void> = [];

// Mirror automatic resource synchronization to the control panel.
watch(contentProgress, (progress) => {
  void emitTo("panel", "twogether://content/progress", progress).catch(() => {});
}, { flush: "sync" });
/** How long a bubble stays before auto-hiding. */
const BUBBLE_MS = 5000;
/** Bubble shows at most 2 lines × 15 chars so it won't cover the head. */
const BUBBLE_CHARS_PER_LINE = 15;
const BUBBLE_MAX_LINES = 2;

/** Format companion durations for the compact hover panel. */
function formatDuration(ms: number | undefined) {
  if (ms == null) return "--";
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 3600)}时${Math.floor(seconds / 60) % 60}分${seconds % 60}秒`;
}

const companionTime = computed(() => formatDuration(activityStats.value?.companionMs));
const activeTime = computed(() => {
  if (activityError.value) return activityError.value;
  if (!activityStats.value) return "--";
  return activityStats.value.keyboardEnabled ? formatDuration(activityStats.value.activeMs) : "需开启输入统计";
});
const idleTime = computed(() => {
  if (activityError.value) return activityError.value;
  if (!activityStats.value) return "--";
  return activityStats.value.keyboardEnabled ? formatDuration(activityStats.value.idleMs) : "需开启输入统计";
});
const inputCounts = computed(() => {
  if (activityError.value) return activityError.value;
  if (!activityStats.value) return "--";
  if (!activityStats.value.keyboardEnabled) return "需开启输入统计";
  return `${activityStats.value.keyPresses.toLocaleString()} / ${activityStats.value.mouseClicks.toLocaleString()}`;
});

/** Refresh the process-wide totals only while the hover panel is open. */
async function refreshActivity() {
  if (activityLoading) return;
  activityLoading = true;
  try {
    activityStats.value = await invoke("get_activity_stats");
    activityError.value = "";
  } catch {
    activityStats.value = null;
    activityError.value = "统计读取失败";
  } finally {
    activityLoading = false;
  }
}

/** Open the panel when the pointer touches the character. */
function showActivity() {
  activityVisible.value = true;
  void refreshActivity();
  if (!activityTimer) activityTimer = window.setInterval(refreshActivity, 1000);
}

/** Stop polling after the pointer leaves the character and its controls. */
function hideActivity() {
  activityVisible.value = false;
  if (activityTimer) window.clearInterval(activityTimer);
  activityTimer = undefined;
}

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

/** Play each action once when several exist so finished can advance the random cycle. */
function shouldPlayOnce(): boolean {
  return onboardingComplete.value && availableActions.value.length > 1;
}

/** Pick the next action from every available one, avoiding an immediate repeat when possible. */
function pickRandomAction(exclude?: ActionId): ActionId | undefined {
  let choices = availableActions.value.map((item) => item.actionId);
  if (choices.length > 1 && exclude) choices = choices.filter((id) => id !== exclude);
  if (!choices.length) return undefined;
  return choices[Math.floor(Math.random() * choices.length)];
}

/** Replay supported actions; when several exist each run ends and continues the random cycle. */
async function playAction(next: ActionId, once = shouldPlayOnce()) {
  if (!onboardingComplete.value && next !== getDefaultAction(characterId.value)) return;
  if (!availableActions.value.some((item) => item.actionId === next)) return;
  const request = ++actionRequest;
  const character = characterId.value;
  void emitTo("panel", "twogether://action/error", "").catch(() => {});
  try {
    await ensureAction(character, next);
  } catch (error) {
    if (request === actionRequest && character === characterId.value) {
      const message = `动作加载失败：${error instanceof Error ? error.message : String(error)}，请重试`;
      showBubble(message);
      void emitTo("panel", "twogether://action/error", message).catch(() => {});
    }
    return;
  }
  if (request !== actionRequest || character !== characterId.value) return;
  action.value = next;
  playOnce.value = once;
  playback.value += 1;
  appliedRequest = request;
}

/** Continue the random cycle without cancelling a newer click or panel request still downloading. */
async function continueRandom(exclude: ActionId): Promise<void> {
  const request = actionRequest;
  const applied = appliedRequest;
  const character = characterId.value;
  if (request !== applied) return;
  let choices = availableActions.value.map((item) => item.actionId);
  if (choices.length > 1) choices = choices.filter((id) => id !== exclude);
  while (choices.length) {
    const index = Math.floor(Math.random() * choices.length);
    const next = choices[index];
    try {
      await ensureAction(character, next);
    } catch {
      if (request !== actionRequest || applied !== appliedRequest || character !== characterId.value) return;
      choices.splice(index, 1);
      continue;
    }
    if (request !== actionRequest || applied !== appliedRequest || character !== characterId.value) return;
    action.value = next;
    playOnce.value = shouldPlayOnce();
    playback.value += 1;
    appliedRequest = request;
    return;
  }
  if (request !== actionRequest || applied !== appliedRequest || character !== characterId.value) return;
  action.value = getDefaultAction(character);
  playOnce.value = false;
  playback.value += 1;
  appliedRequest = request;
}

/** After one action ends, pick another without immediately repeating the same one. */
function finishAction() {
  if (actionRequest !== appliedRequest) return Promise.resolve();
  if (!onboardingComplete.value) {
    action.value = getDefaultAction(characterId.value);
    playOnce.value = false;
    playback.value += 1;
    return Promise.resolve();
  }
  return continueRandom(action.value);
}

/** Recover optional rendering failures by advancing the random cycle when possible. */
function onActionFailure() {
  showBubble("动作显示失败，请重试");
  void emitTo("panel", "twogether://action/error", "动作显示失败，请重试").catch(() => {});
  if (availableActions.value.length > 1) void finishAction();
  else if (action.value !== getDefaultAction(characterId.value)) void finishAction();
}

/** Keep the character, bubble, and hover controls inside the native window. */
async function onCharacterResize(size: { width: number; height: number }) {
  const height = size.height + PET_TOP_UI;
  if (startupPosition) {
    const saved = startupPosition;
    startupPosition = undefined;
    petHeight = height;
    // The first resize carries the decoded action's real dimensions, not the placeholder's.
    startupPlacement = nextTick(async () => {
      const character = petStage.value?.querySelector<HTMLElement>(".stage");
      if (!character) return;
      if (!saved.physicalPosition) await setWindowPosition(saved.x, saved.y);
      await placePetAtStartup(character, scale.value, height, saved.physicalPosition);
      await persistPosition();
    }).catch((error) => {
      console.warn("Unable to place the pet at startup", error);
    }).finally(() => {
      startupPlacement = undefined;
      scheduleHitRegionRefresh();
    });
    await startupPlacement;
    return;
  }
  if (startupPlacement) await startupPlacement;
  if (displayPlacement) await displayPlacement;
  if (height === petHeight) return;
  petHeight = height;
  await setPetWindowScale(scale.value, petHeight);
}

/** Show bubble immediately (replace current); auto-hide after a short while. */
function showBubble(text: string) {
  const next = text.trim();
  if (!next) return;
  bubbleText.value = formatBubbleText(next);
  scheduleHitRegionRefresh();
  if (bubbleTimer) window.clearTimeout(bubbleTimer);
  bubbleTimer = window.setTimeout(() => {
    bubbleText.value = "";
    scheduleHitRegionRefresh();
  }, BUBBLE_MS);
}

/** Persist the final origin after dragging, restoring or scaling the pet. */
async function persistPosition() {
  const pos = await getWindowPlacement();
  await savePetState({ ...pos, scale: scale.value });
}

/** Play one random action on click without immediately repeating the current one; dragging only moves. */
async function onPetPointerDown(event: PointerEvent) {
  if (startupPlacement || displayPlacement) return;
  petDragging = true;
  try {
    if (await startWindowDrag(event)) {
      await persistPosition();
      return;
    }
  } finally {
    petDragging = false;
  }
  if (!onboardingComplete.value) return;
  const next = pickRandomAction(action.value);
  if (!next || next === action.value) return;
  void playAction(next, true);
}

/** Incoming web message: save mail, update badge, show latest content. */
async function onIncomingMail(text: string, eventId?: string, image?: InboxImage) {
  const { mail, totalToday } = await addMail(text, eventId, image);
  todayMailCount.value = totalToday;
  await emitInboxMail(totalToday);
  if (image && !isQuietTime(quietHours)) {
    void floatInboxImage(mail.id, false).catch((error) => {
      console.warn("Unable to float incoming picture; retained in inbox", error);
    });
  }
  await noticeQueue.enqueue(image ? "收到一张图片，打开留言信箱查看" : mail.text, "message");
}

/** Click envelope: open panel to browse today's mails. */
async function openEnvelope(event: MouseEvent) {
  event.stopPropagation();
  await openPanelWindow();
  await emitTo("panel", EVENT_INBOX_LIST, null);
}

/** Report once after the inbox connection confirms the server is reachable. */
async function reportInstallation() {
  if (installationReported) return;
  try {
    const deviceId = await ensureInstallId();
    const platform = /Windows/i.test(navigator.userAgent) ? "windows" : /Macintosh|Mac OS X/i.test(navigator.userAgent) ? "macos" : "unknown";
    await apiRequest("/statistics/installations", {
      method: "POST",
      body: { deviceId, platform },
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
    document.querySelectorAll<HTMLElement>(".pet-stage .stage, .pet-stage .activity-panel, .pet-stage .bubble, .pet-stage .bubble-tail, .pet-stage .envelope, .pet-stage .badge"),
    (element) => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return null;
      const x = Math.floor(rect.left * ratio);
      const y = Math.floor(rect.top * ratio);
      return {
        x,
        y,
        width: Math.ceil(rect.right * ratio) - x,
        height: Math.ceil(rect.bottom * ratio) - y,
      };
    },
  ).filter((region): region is NonNullable<typeof region> => !!region);
  void setPetHitRegions(regions);
}

/** Windows SetWindowRgn clips painting; refresh after bubble layout/animation. */
function scheduleHitRegionRefresh() {
  void nextTick(() => {
    updateHitRegions();
    if (hitRegionTimer) window.clearTimeout(hitRegionTimer);
    hitRegionTimer = window.setTimeout(() => {
      updateHitRegions();
      hitRegionTimer = undefined;
    }, 220);
  });
}

/** Refit the current placement after Windows has applied display settings. */
async function refreshDisplay() {
  if (startupPlacement) await startupPlacement;
  if (disposed || startupPosition) return;
  if (petDragging) {
    scheduleDisplayRefresh();
    return;
  }
  const character = petStage.value?.querySelector<HTMLElement>(".stage");
  if (!character?.isConnected || !availableActions.value.length) return;
  try {
    await setPetHitRegions([]);
    await placePetAtStartup(character, scale.value, petHeight);
    if (!disposed) await persistPosition();
  } finally {
    if (!disposed) scheduleHitRegionRefresh();
  }
}

/** Merge bursts of native display events and serialize geometry updates. */
function scheduleDisplayRefresh() {
  if (disposed) return;
  if (displayRefreshTimer) window.clearTimeout(displayRefreshTimer);
  displayRefreshTimer = window.setTimeout(() => {
    displayRefreshTimer = undefined;
    if (displayPlacement) {
      scheduleDisplayRefresh();
      return;
    }
    displayPlacement = refreshDisplay().catch((error) => {
      console.warn("Unable to adapt the pet to display changes", error);
    }).finally(() => {
      displayPlacement = undefined;
    });
  }, 300);
}

/** Reconnect the inbox with the current character without changing its share code. */
function connectInbox(code: string) {
  closeInbox?.();
  closeInbox = undefined;
  if (!availableActions.value.length) return;
  closeInbox = subscribeInbox(code, {
    onConnected: () => {
      void reportInstallation();
    },
    onMessage: (text) => {
      void onIncomingMail(text);
    },
    onAction: (actionId) => {
      if (!isQuietTime(quietHours)) playAction(actionId);
    },
  }, characterId.value);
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
  unsubscribers.push(await getCurrentWindow().onScaleChanged(scheduleDisplayRefresh));
  unsubscribers.push(await listen("twogether://display/change", scheduleDisplayRefresh));
  startDesktopPresence();

  const state = await loadPetState();
  onboardingComplete.value = state.onboardingComplete;
  unsubscribers.push(await listen("twogether://onboarding/complete", () => {
    onboardingComplete.value = true;
    void loadPetState().then(saved => {
      reminderRunner?.restart(saved.reminders);
      holidayRunner?.start(saved.holidayGreeting, holidayRemote);
    });
  }));
  unsubscribers.push(await listen(EVENT_UPDATE_QUERY, () => { void publishUpdateProgress(); }));
  unsubscribers.push(await listen(EVENT_UPDATE_REQUEST, () => {
    void loadPetState().then((saved) => checkForUpdate(saved.updateMode)).catch(() => {});
  }));
  quietHours = state.quietHours;
  await noticeQueue.start(quietHours);
  noticeTimer = window.setInterval(() => { void noticeQueue.tick().catch(() => {}); }, 1000);
  scale.value = Math.min(1, Math.max(0.1, state.scale || 1));
  playbackSpeed.value = state.playbackSpeed ?? PLAYBACK_SPEED_DEFAULT;
  if (state.characterId) startupPosition = state;
  characterId.value = state.characterId;
  if (!characterId.value || !state.onboardingComplete) await openPanelWindow();
  playAction(getDefaultAction(characterId.value));
  if (!state.characterId) {
    await setWindowPosition(state.x, state.y);
    await setPetWindowScale(scale.value, petHeight);
  }
  await setClickThrough(state.clickThrough);
  await setAlwaysOnTop(state.alwaysOnTop ?? true);
  todayMailCount.value = await countTodayMails();

  const inboxCode = await ensureInboxCode(createInboxCode);
  connectInbox(inboxCode);
  inboxReady.value = true;
  void connectDesktopUser().catch(() => {});
  unsubscribers.push(await listen(EVENT_INBOX_RETRY, () => {
    void connectDesktopUser().then(retryIssue).catch(() => {});
  }));

  unsubscribers.push(watch(contentRevision, () => {
    if (characterId.value && !getCharacters().some((item) => item.id === characterId.value)) {
      startupPosition = undefined;
      characterId.value = "";
      void savePetState({ characterId: characterId.value });
      void openPanelWindow();
    }
    playAction(getDefaultAction(characterId.value));
    connectInbox(inboxCode);
  }));
  unsubscribers.push(await listen<{ reload?: boolean }>("twogether://content/sync", ({ payload }) => { void restoreContent(characterId.value, payload?.reload === true); }));

  reminderRunner = new ReminderRunner((text, settings) => noticeQueue.enqueue(text, "reminder", settings.notifyBubble, settings.notifySystem), true);
  if (onboardingComplete.value) reminderRunner.restart(state.reminders);

  reminderSettings = state.reminders;
  holidayRunner = new HolidayGreetingRunner((text) => noticeQueue.enqueue(text, "reminder", reminderSettings?.notifyBubble ?? true, reminderSettings?.notifySystem ?? true));
  if (onboardingComplete.value) holidayRunner.start(state.holidayGreeting, holidayRemote);
  const refreshHolidayRemote = async () => {
    const remote = await fetchHolidayRemote().catch(() => null);
    if (!remote) return;
    holidayRemote = remote;
    holidayRunner?.setRemote(remote);
  };
  void refreshHolidayRemote();
  holidayRemoteTimer = window.setInterval(() => { void refreshHolidayRemote(); }, 30 * 60 * 1000);
  unsubscribers.push(await listen("twogether://holiday-greeting/change", async () => {
    const saved = await loadPetState();
    holidayRunner?.start(saved.holidayGreeting, holidayRemote);
  }));

  unsubscribers.push(await onAction(playAction));
  unsubscribers.push(await listen<{ name: string }>(EVENT_OWNER_NAME, ({ payload }) => {
    const name = payload.name.trim().slice(0, 20);
    if (name) {
      noticeQueue.pauseFor(BUBBLE_MS + 500);
      showBubble(`${name}，今天也要加油哦！`);
    }
  }));
  unsubscribers.push(await listen("twogether://quiet-hours/change", async () => {
    quietHours = (await loadPetState()).quietHours;
    noticeQueue.configure(quietHours);
    await noticeQueue.tick();
  }));
  unsubscribers.push(await listen("twogether://notices/clear", () => { void noticeQueue.clearHistory(); }));
  unsubscribers.push(
    await onCharacter(async (nextCharacter) => {
      if (!await restoreContent(nextCharacter) && nextCharacter) {
        await syncContent(nextCharacter).catch(() => {});
      }
      if (nextCharacter && !getAction(getDefaultAction(nextCharacter), nextCharacter).frames.length) return;
      if (nextCharacter !== characterId.value) startupPosition = undefined;
      characterId.value = nextCharacter;
      playAction(getDefaultAction(characterId.value));
      connectInbox(inboxCode);
    }),
  );
  unsubscribers.push(
    await onScale(async (nextScale) => {
      if (startupPlacement) await startupPlacement;
      if (displayPlacement) await displayPlacement;
      scale.value = nextScale;
      await setPetWindowScale(nextScale, petHeight);
      await persistPosition();
    }),
  );
  unsubscribers.push(
    await onPlaybackSpeed(async (nextSpeed) => {
      playbackSpeed.value = nextSpeed;
      await savePetState({ playbackSpeed: nextSpeed });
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
      reminderSettings = reminders;
      reminderRunner?.restart(reminders);
      await savePetState({ reminders });
    }),
  );
  unsubscribers.push(
    await onInboxMail((totalToday) => {
      todayMailCount.value = totalToday;
    }),
  );
  await restoreContent(characterId.value);
  closeContent = subscribeContent(async () => {
    let resultText = "";
    await syncApplicationResults().then(async results => {
      if (results.length) resultText = results.length === 1 ? `${results[0].characterName}申请${results[0].status === "approved" ? "已通过" : "未通过"}` : `有${results.length}条新的授权审核结果`;
      await emitTo("panel", "twogether://applications/updated", null);
    }).catch(() => {});
    const previous = contentNotice.value?.id;
    try {
      await syncContent(characterId.value);
      const updated = !!contentNotice.value && previous !== contentNotice.value.id;
      if (updated && !resultText && characterId.value && !isQuietTime(quietHours)) {
        noticeQueue.pauseFor(BUBBLE_MS + 500);
        showBubble("伙伴资源已更新");
      }
      await emitTo("panel", "twogether://content/updated", { updated });
    } catch (error) {
      if (!resultText && characterId.value && !isQuietTime(quietHours)) {
        noticeQueue.pauseFor(BUBBLE_MS + 500);
        showBubble("资源同步失败，将自动重试");
      }
      throw error;
    } finally {
      if (resultText && !isQuietTime(quietHours)) {
        noticeQueue.pauseFor(BUBBLE_MS + 500);
        showBubble(resultText);
      }
    }
  });
  void checkForUpdate(state.updateMode).catch(() => {
    // A failed startup check must not interrupt the pet window.
  });
});

onUnmounted(() => {
  disposed = true;
  inboxReady.value = false;
  actionRequest++;
  if (displayRefreshTimer) window.clearTimeout(displayRefreshTimer);
  if (hitRegionTimer) window.clearTimeout(hitRegionTimer);
  if (noticeTimer) window.clearInterval(noticeTimer);
  closeContent?.();
  hideActivity();
  if (bubbleTimer) window.clearTimeout(bubbleTimer);
  reminderRunner?.stop();
  holidayRunner?.stop();
  if (holidayRemoteTimer) window.clearInterval(holidayRemoteTimer);
  closeInbox?.();
  hitRegionObserver?.disconnect();
  window.removeEventListener("resize", updateHitRegions);
  unsubscribers.forEach((fn) => fn());
});
</script>

<template>
  <div class="pet-root">
    <div v-show="availableActions.length > 0" ref="petStage" class="pet-stage" :style="{ transform: `translateX(-50%) scale(${scale})` }" @pointerleave="hideActivity">
      <section v-if="activityVisible && !bubbleText" class="activity-panel" aria-label="今日简报" @pointerenter="showActivity">
        <dl>
          <div><dt>今日陪伴</dt><dd>{{ companionTime }}</dd></div>
          <div><dt>活跃</dt><dd>{{ activeTime }}</dd></div>
          <div><dt>摸鱼</dt><dd>{{ idleTime }}</dd></div>
          <div><dt>按键 / 点击</dt><dd>{{ inputCounts }}</dd></div>
        </dl>
      </section>
      <div v-if="bubbleText" class="bubble">{{ bubbleText }}<span class="bubble-tail" aria-hidden="true"><i></i><i></i><i></i></span></div>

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

      <CharacterView
        :action="action"
        :character="characterId"
        :playback-speed="playbackSpeed"
        :playback="playback"
        :play-once="playOnce"
        @resize="onCharacterResize"
        @finished="finishAction"
        @failed="onActionFailure"
        @pointerenter="showActivity"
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
  position: relative;
  background: transparent;
}

.pet-stage {
  position: absolute;
  left: 50%;
  bottom: 0;
  display: grid;
  place-items: end center;
  transform-origin: center bottom;
  /* Wide enough so a 15-char bubble is not clipped. */
  min-width: 280px;
}

.activity-panel {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  z-index: 6;
  width: 280px;
  padding: 8px 12px;
  border: 1px solid #f0d4de;
  border-radius: 8px;
  background: #fff8fa;
  color: #3e3a44;
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  font-size: 12px;
  line-height: 24px;
  cursor: default;
}

.activity-panel dl,
.activity-panel dd {
  margin: 0;
}

.activity-panel dl > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.activity-panel dd {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  white-space: nowrap;
}

.bubble {
  position: absolute;
  left: 50%;
  top: 0;
  z-index: 6;
  /* Width follows JS 15-char lines; do not max-width or CSS will re-wrap. */
  width: max-content;
  max-width: none;
  padding: 11px 14px;
  border: 1px solid #f0d4de;
  border-radius: 18px;
  background: #fff8fa;
  color: #3e3a44;
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  white-space: pre-line;
  word-break: keep-all;
  overflow-wrap: normal;
  pointer-events: none;
  box-sizing: border-box;
  /* Keep inside PET_TOP_UI; too high and pet-root overflow clips the bubble. */
  transform: translate(-50%, -76px);
  animation: bubble-in 200ms ease-out;
}

/* Cute trail of dots toward the character (not a rotated square / triangle). */
.bubble-tail {
  position: absolute;
  left: 50%;
  bottom: -22px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  width: 14px;
  margin-left: -7px;
}

.bubble-tail i {
  display: block;
  border: 1px solid #f0d4de;
  border-radius: 50%;
  background: #fff8fa;
  box-sizing: border-box;
}

.bubble-tail i:nth-child(1) { width: 8px; height: 8px; }
.bubble-tail i:nth-child(2) { width: 6px; height: 6px; }
.bubble-tail i:nth-child(3) { width: 4px; height: 4px; }

@keyframes bubble-in {
  from {
    opacity: 0;
    transform: translate(-50%, calc(-76px + 6px)) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translate(-50%, -76px) scale(1);
  }
}

.envelope {
  position: absolute;
  right: 0;
  bottom: 8px;
  z-index: 7;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 14px;
  background: linear-gradient(180deg, #fff7e4, #ffe08a);
  color: #5c4018;
  cursor: pointer;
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
  pointer-events: none;
}
</style>
