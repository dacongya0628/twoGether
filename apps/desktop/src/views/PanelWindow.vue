<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { disable as disableAutostart, enable as enableAutostart, isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import QRCode from "qrcode";
import { Bell, Check, Clock, Copy, Download, Eye, EyeOff, Hand, Heart, Inbox, Info, LockKeyhole, MessageCircle, Plus, RefreshCw, Send, Settings, Smile, Trash2, Users, X } from "lucide-vue-next";
import { PLAYBACK_SPEED_DEFAULT, PLAYBACK_SPEED_MAX, PLAYBACK_SPEED_MIN, getAction, getActions, getCharacters, getDefaultAction, type ActionId, type CharacterId } from "../character/animations";
import { clearUnusedContent, contentNotice, contentProgress, dismissContentNotice, downloadCharacter, getCharacterDownloads, getContentCacheUsage, removeCharacterDownload, restoreContent, syncContent, type ContentCacheUsage, type ContentProgress } from "../character/content";
import WeekdayPicker from "../components/WeekdayPicker.vue";
import LocalCharacters from "../components/LocalCharacters.vue";
import InboxMailList from "../components/InboxMailList.vue";
import InboxImageSettings from "../components/InboxImageSettings.vue";
import { localCharacters } from "../character/local-characters";
import { loadPetState, savePetState } from "../desktop/storage";
import { connectDesktopUser, desktopUser, loadDesktopUser, saveNickname } from "../desktop/user";
import { applicationResults, readApplicationResult, restoreApplicationResults, syncApplicationResults, type ApplicationResult } from "../desktop/application-results";
import {
  emitAction,
  emitAlwaysOnTop,
  emitCharacter,
  emitClickThrough,
  emitInboxMail,
  emitPlaybackSpeed,
  emitReminders,
  emitScale,
  EVENT_OWNER_NAME,
  onInboxMail,
} from "../desktop/events";
import { setPetVisible } from "../desktop/window";
import { EVENT_INBOX_LIST, EVENT_INBOX_RETRY, useInboxCredential, useOwnedInbox } from "../desktop/owned-inbox";
import { apiRequest, IS_TEST_BUILD } from "../api/client";
import { clearMails, loadMails, type InboxMail } from "../desktop/inbox-mail";
import { EMPTY_UPDATE_PROGRESS, EVENT_UPDATE_PROGRESS, EVENT_UPDATE_QUERY, EVENT_UPDATE_REQUEST, type UpdateMode, type UpdateProgress } from "../desktop/updater";
import { isQuietTime, normalizeQuietHours } from "../desktop/quiet-hours";
import { loadNotices, EVENT_NOTICE_QUEUE, type NoticeState } from "../desktop/notice-queue";
import {
  clampInterval,
  createReminderId,
  DEFAULT_REMINDERS,
  normalizeReminders,
  nextScheduledAt,
  REMINDER_WEEKDAYS,
  type ReminderPresetId,
  type ReminderSettings,
  type ScheduledReminder,
} from "../desktop/reminders";
import {
  BUILTIN_HOLIDAYS,
  createLocalHolidayId,
  DEFAULT_HOLIDAY_GREETING,
  normalizeHolidayGreeting,
  type HolidayGreetingSettings,
} from "../desktop/holidays";
import logoUrl from "../assets/logo/logo.png";
import donateWechatUrl from "../assets/donate/wx.jpg";
import donateAlipayUrl from "../assets/donate/zfb.jpg";

const scale = ref(1);
const characterId = ref<CharacterId>("");
const playbackSpeed = ref(PLAYBACK_SPEED_DEFAULT);
const clickThrough = ref(false);
const alwaysOnTop = ref(true);
const autoStart = ref(false);
const petVisible = ref(true);
const inboxCredential = useInboxCredential();
const { code: inboxCode, issueFailed: inboxIssueFailed, retryIssue } = useOwnedInbox(inboxCredential);
const inboxRetrying = ref(false);
let unlistenInboxList: (() => void) | undefined;
const ownerName = ref("");
const nicknameDraft = ref("");
const nicknameStatus = ref("");
const nicknameBusy = ref(false);
const userCodeCopied = ref(false);
const reportUsage = ref(false);
const reportingBusy = ref(false);
const reportingStatus = ref("");
const onboardingComplete = ref(true);
const panelReady = ref(false);
const onboardingStep = ref(1);
const selfTestStage = ref<"idle" | "sending" | "waiting" | "received" | "error">("idle");
const selfTestStatus = ref("");
const selfTestBusy = computed(() => selfTestStage.value === "sending" || selfTestStage.value === "waiting");
let selfTestText = "";
let selfTestTimer: number | undefined;
let selfTestRequest: AbortController | undefined;
const copied = ref(false);
const reminders = ref<ReminderSettings>(normalizeReminders(DEFAULT_REMINDERS));
const customDraft = ref("");
const customInterval = ref(60);
const customWeekdays = ref(REMINDER_WEEKDAYS.map((day) => day.value));
const scheduledDraft = ref("");
const scheduledAt = ref("");
const scheduledRepeat = ref<"once" | "weekly">("once");
const scheduledWeekdays = ref(REMINDER_WEEKDAYS.map((day) => day.value));
const scheduledError = ref("");
const holidayGreeting = ref<HolidayGreetingSettings>(normalizeHolidayGreeting(DEFAULT_HOLIDAY_GREETING));
const holidayDraft = ref({ name: "", date: "", greeting: "" });
const holidayError = ref("");
const mails = ref<InboxMail[]>([]);
const statistics = ref<{ downloads: number; installs: number } | null>(null);
const developer = ref<{ name: string; email: string; wechatQr: string; qqQr: string } | null>(null);
const developerStatus = ref("");
const developerEmailCopied = ref(false);
const feedbackText = ref("");
const feedbackStatus = ref("");
const feedbackBusy = ref(false);
const feedbackError = ref(false);
const updateMode = ref<UpdateMode>("confirm");
const appVersion = ref("");
const updateProgress = ref<UpdateProgress>({ ...EMPTY_UPDATE_PROGRESS });
const updateBusy = computed(() => ["checking", "confirming", "downloading", "installing", "restarting"].includes(updateProgress.value.stage));
const updatePercent = computed(() => updateProgress.value.total ? Math.min(100, Math.floor(updateProgress.value.downloaded / updateProgress.value.total * 100)) : undefined);
const updateStatus = computed(() => ({
  idle: "", checking: "正在检查更新…", confirming: `发现 v${updateProgress.value.version}，等待确认`,
  downloading: `正在下载 v${updateProgress.value.version}`, installing: "下载已校验，正在启动安装…",
  restarting: "安装完成，正在重启…", current: "当前已是最新版本", cancelled: "已稍后安装",
  unavailable: updateProgress.value.error || "请在桌面应用中检查更新", error: updateProgress.value.error,
})[updateProgress.value.stage]);
let unlistenUpdate: (() => void) | undefined;
const contentStatus = ref("");
const contentBusy = ref(false);
const cacheUsage = ref<ContentCacheUsage | null>(null);
const cacheBusy = ref(false);
const cacheStatus = ref("");
const cacheError = ref(false);
const quietHours = ref(normalizeQuietHours());
const quietSaving = ref(false);
const quietError = ref("");
const quietActive = ref(false);
const notices = ref<NoticeState>({ pending: [], history: [], messages: 0, reminders: 0 });
let quietTimer: number | undefined;
let unlistenNotices: (() => void) | undefined;
let unlistenContent: (() => void) | undefined;
let unlistenProgress: (() => void) | undefined;
let unlistenActionError: (() => void) | undefined;
const actionError = ref("");
const remoteContentProgress = ref<ContentProgress | null>(null);
const syncProgress = computed(() => contentProgress.value ?? remoteContentProgress.value);
let unlistenMail: (() => void) | undefined;
const activeTab = ref("pet");
const tabs = [
  { id: "pet", label: "我的伙伴", icon: Users },
  { id: "characters", label: "角色管理", icon: Smile },
  { id: "activity", label: "陪伴统计", icon: Clock },
  { id: "reminders", label: "贴心提醒", icon: Bell },
  { id: "inbox", label: "留言信箱", icon: Inbox },
  { id: "settings", label: "偏好设置", icon: Settings },
  { id: "about", label: "关于与联系", icon: Info },
];
type ActivityStats = {
  companionMs: number;
  activeMs: number;
  idleMs: number;
  keyPresses: number;
  mouseClicks: number;
  keyboardEnabled: boolean;
  keyboardStatus: "disabled" | "listening" | "permission_required" | "unavailable";
  appUsageEnabled: boolean;
  apps: Array<{ name: string; path?: string; ms: number }>;
  streakDays: number;
  totalCompanionMs: number;
  usageDays: number;
};
const activityStats = ref<ActivityStats | null>(null);
const activityError = ref("");
const activitySaving = ref(false);
const appUsageSaving = ref(false);
const sharePreview = ref("");
const shareStatus = ref("");
const shareBusy = ref(false);
const appIcons = ref<Record<string, string>>({});
let activityTimer: number | undefined;
let activityLoading = false;
let iconLoading = false;
const availableActions = computed(() => getActions(characterId.value));
const unreadCount = computed(() => mails.value.filter((item) => !item.read).length);
const characterChoices = computed(getCharacters);
const characterScope = ref("all"), characterSearch = ref(""), characterPage = ref(0);
const characterDownloads = ref<Awaited<ReturnType<typeof getCharacterDownloads>>>({});
const characterTask = ref("");
const filteredCharacters = computed(() => characterChoices.value.filter(choice => {
  const local = localCharacters.value.some(item => item.id === choice.id);
  return (characterScope.value === "local" ? local : characterScope.value === "downloaded" ? !local && characterDownloads.value[choice.id]?.ready : !local)
    && choice.label.toLocaleLowerCase().includes(characterSearch.value.trim().toLocaleLowerCase());
}));
const characterPages = computed(() => Math.max(1, Math.ceil(filteredCharacters.value.length / 12)));
const visibleCharacters = computed(() => filteredCharacters.value.slice(characterPage.value * 12, (characterPage.value + 1) * 12));
const selectedPartner = computed(() => characterChoices.value.find(choice => choice.id === characterId.value));
watch([characterScope, characterSearch], () => { characterPage.value = 0; });
watch(characterPages, pages => { characterPage.value = Math.min(characterPage.value, pages - 1); });
const failedPreviews = ref<Record<string, boolean>>({});
interface DiscoverableCharacter {
  id: string;
  name: string;
  gender: string;
  accessMode: "public" | "request" | "invite";
  canUse: boolean;
  status: "available" | "none" | "pending" | "approved" | "rejected" | "revoked" | "disabled";
  reason: string;
  reviewNote: string;
}
const discoverableCharacters = ref<DiscoverableCharacter[]>([]);
const lockedCharacters = computed(() => discoverableCharacters.value.filter((item) => !item.canUse));
const discoveryBusy = ref(false);
const discoveryStatus = ref("");
const discoveryReady = ref(false);
const accessBusy = ref(false);
const inviteDraft = ref("");
const accessStatus = ref("");
const applicationDialog = ref<HTMLDialogElement | null>(null);
const applyingCharacter = ref<{ id: string; name: string; inviteCode?: string } | null>(null);
const applicationReason = ref("");
const applicationStatus = ref("");
const accessStatusNames: Record<string, string> = { none: "可申请", pending: "待审核", rejected: "已拒绝", revoked: "授权已撤销", disabled: "受限资源已停用" };
let discoveryTimer: number | undefined;
let unlistenResults: (() => void) | undefined;

/** Take the user to their partners while acknowledging only the displayed review. */
async function viewApplicationResult(item: ApplicationResult) {
  activeTab.value = "characters";
  await readApplicationResult(item);
  void refreshContent();
}

/** Refresh personal choices and notify the pet after an import, edit or removal. */
async function onLocalCharactersChange() {
  await restoreContent("");
  if (characterId.value && !getCharacters().some(item => item.id === characterId.value)) {
    characterId.value = "";
    await savePetState({ characterId: "" });
  }
  failedPreviews.value = {};
  await emitCharacter(characterId.value);
}

/** Refresh safe metadata independently so discovery failures cannot invalidate offline artwork. */
async function refreshDiscovery() {
  if (discoveryBusy.value) return;
  discoveryBusy.value = true;
  try {
    await connectDesktopUser();
    discoverableCharacters.value = await apiRequest<DiscoverableCharacter[]>("/desktop-user/characters", { token: desktopUser.value?.token, signal: AbortSignal.timeout(15_000) });
    discoveryReady.value = true;
    discoveryStatus.value = "";
  } catch {
    discoveryReady.value = false;
    discoveryStatus.value = "申请状态暂时无法连接，请联网后刷新";
  } finally { discoveryBusy.value = false; }
}

/** Open an application against the current identity with an optional private invitation. */
function openApplication(character: { id: string; name: string; inviteCode?: string; reason?: string }) {
  applyingCharacter.value = character;
  applicationReason.value = character.reason ?? "";
  applicationStatus.value = "";
  applicationDialog.value?.showModal();
}

/** Resolve only the invited role's label before asking the user to submit an application. */
async function resolveInvitation() {
  if (accessBusy.value || !inviteDraft.value.trim()) return;
  accessBusy.value = true; accessStatus.value = "";
  try {
    await connectDesktopUser();
    const character = await apiRequest<{ id: string; name: string }>("/desktop-user/invitation", { method: "POST", token: desktopUser.value?.token, body: { code: inviteDraft.value.trim() }, signal: AbortSignal.timeout(15_000) });
    openApplication({ ...character, inviteCode: inviteDraft.value.trim() });
  } catch (error) { accessStatus.value = error instanceof Error ? error.message : "邀请码验证失败"; }
  finally { accessBusy.value = false; }
}

/** Submit once and keep failed form copy available for a deliberate retry. */
async function submitApplication() {
  const character = applyingCharacter.value;
  if (accessBusy.value || !character) return;
  accessBusy.value = true; applicationStatus.value = "";
  try {
    await apiRequest(`/desktop-user/characters/${encodeURIComponent(character.id)}/apply`, { method: "POST", token: desktopUser.value?.token, body: { reason: applicationReason.value, inviteCode: character.inviteCode }, signal: AbortSignal.timeout(15_000) });
    applicationDialog.value?.close(); applyingCharacter.value = null; applicationReason.value = "";
    inviteDraft.value = ""; accessStatus.value = "申请已提交，等待管理员审核";
    await refreshDiscovery();
  } catch (error) { applicationStatus.value = error instanceof Error ? error.message : "申请提交失败"; }
  finally { accessBusy.value = false; }
}

watch(activeTab, (tab) => { if (tab === "characters") { void refreshDiscovery(); void refreshCacheUsage(); } });

/** Refresh managed resource sizes after selection changes or either window finishes syncing. */
async function refreshCacheUsage() {
  try { cacheUsage.value = await getContentCacheUsage(characterId.value); }
  catch { cacheUsage.value = null; }
  try { characterDownloads.value = await getCharacterDownloads(); }
  catch { characterDownloads.value = {}; }
}

/** Download or remove inactive managed artwork while leaving the current pet unchanged. */
async function manageCharacterDownload(id: string, remove = false) {
  if (characterTask.value || contentBusy.value || cacheBusy.value || syncProgress.value) return;
  characterTask.value = id; contentStatus.value = "";
  try {
    if (remove) await removeCharacterDownload(id); else await downloadCharacter(id);
    contentStatus.value = remove ? "已清理该角色的独占缓存，共用资源继续保留" : "角色全部动作已下载，可离线使用";
  } catch (error) { contentStatus.value = error instanceof Error ? error.message : "资源操作失败，请重试"; }
  finally { characterTask.value = ""; await refreshCacheUsage(); }
}

/** Select only after offline restoration or online download has completed successfully. */
async function selectCharacter(id: string) {
  if (contentBusy.value || cacheBusy.value || characterTask.value || syncProgress.value || characterId.value === id) return;
  characterId.value = id;
  await onCharacterChange();
}

/** Persist the name before moving to the optional message test. */
async function advanceOnboarding() {
  if (onboardingStep.value === 1 && characterId.value && !contentBusy.value && !syncProgress.value) onboardingStep.value = 2;
  else if (onboardingStep.value === 2 && ownerName.value.trim()) {
    try { await onOwnerNameChange(); onboardingStep.value = 3; }
    catch { selfTestStatus.value = "名字保存失败，请重试"; }
  }
}

watch([characterId, syncProgress], () => {
  if (!syncProgress.value) void refreshCacheUsage();
});

/** Limit maintenance to resource binaries, preserving identities and working offline artwork. */
async function manageCache(action: "clear" | "download") {
  if (cacheBusy.value || contentBusy.value || syncProgress.value) return;
  if (action === "download" && !characterId.value) return;
  cacheBusy.value = true;
  cacheError.value = false;
  cacheStatus.value = action === "clear" ? "正在清理闲置资源…" : "正在重新下载当前伙伴…";
  try {
    if (action === "clear") {
      const freed = await clearUnusedContent(characterId.value);
      cacheStatus.value = `已清理 ${updateBytes(freed)}${characterId.value ? "，当前伙伴的离线资源已保留" : ""}`;
    } else {
      await syncContent(characterId.value, true);
      if (!getCharacters().some((item) => item.id === characterId.value)) {
        characterId.value = "";
        await savePetState({ characterId: "" });
        await emitCharacter("");
        cacheStatus.value = "当前伙伴已下架或授权已变更，请重新选择";
      } else cacheStatus.value = "当前伙伴已重新下载";
      await emit("twogether://content/sync", { reload: true });
    }
  } catch (error) {
    cacheError.value = true;
    cacheStatus.value = `${action === "clear" ? "清理" : "重新下载"}失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await refreshCacheUsage();
    cacheBusy.value = false;
  }
}

/** Refresh published artwork while retaining the current offline resources on failure. */
async function refreshContent(notify = true) {
  if (contentBusy.value) return false;
  contentBusy.value = true;
  failedPreviews.value = {};
  contentStatus.value = characterId.value ? "正在同步所选角色…" : "正在加载角色列表…";
  try {
    if (localCharacters.value.some(item => item.id === characterId.value)) {
      if (!await restoreContent(characterId.value)) throw new Error("本地素材缺失，请重新导入");
    } else await syncContent(characterId.value);
    if (!nicknameDraft.value) nicknameDraft.value = desktopUser.value?.nickname ?? "";
    if (notify && characterId.value) await emit("twogether://content/sync");
    if (characterId.value && !getCharacters().some((item) => item.id === characterId.value)) {
      characterId.value = "";
      await savePetState({ characterId: characterId.value });
      await emitCharacter(characterId.value);
    }
    contentStatus.value = characterId.value ? "所选角色已同步" : "请选择一个角色";
    return true;
  } catch (error) {
    if (await restoreContent(characterId.value)) {
      contentStatus.value = characterId.value ? "已加载本地缓存的角色资源" : "角色列表加载失败，已加载本地角色列表";
      return !!characterId.value;
    }
    const detail = error instanceof Error ? error.message : String(error);
    contentStatus.value = `${getCharacters().length ? "同步失败，继续使用已缓存的发布资源" : "同步失败，暂无可用的角色资源"}：${detail}`;
    return false;
  }
  finally { contentBusy.value = false; void refreshDiscovery(); }
}

const sayPageBase = import.meta.env.VITE_SAY_PAGE_URL ?? "https://twogether.dacongya.cn";
const shareUrl = computed(() => {
  if (!inboxCode.value) return "";
  const base = sayPageBase.replace(/\/$/, "");
  const params = new URLSearchParams({ code: inboxCode.value });
  const name = ownerName.value.trim();
  if (name) params.set("name", name);
  return `${base}/message.html?${params.toString()}`;
});

/** Refresh the list without treating arrivals or navigation as an explicit read. */
async function refreshMails() {
  mails.value = await loadMails();
  if (selfTestBusy.value && mails.value.some((mail) => mail.text === selfTestText)) {
    if (selfTestTimer) window.clearTimeout(selfTestTimer);
    selfTestStage.value = "received";
    selfTestStatus.value = "本机已收到测试留言";
  }
}

/** Reconnect both windows before retrying their stable inbox code requests. */
async function retryInboxCode() {
  if (inboxRetrying.value) return;
  inboxRetrying.value = true;
  try {
    await connectDesktopUser();
    retryIssue();
    await emitTo("pet", EVENT_INBOX_RETRY, null);
  } catch {
    // Keep the unavailable-link hint visible while offline.
  } finally { inboxRetrying.value = false; }
}

/** Cancel stale attempts when the recipient or name changes, or the panel closes. */
function resetSelfTest() {
  if (selfTestTimer) window.clearTimeout(selfTestTimer);
  selfTestRequest?.abort();
  selfTestText = "";
  selfTestStage.value = "idle";
  selfTestStatus.value = "";
}

/** Send via the public message endpoint and require a matching locally received mail. */
async function sendSelfTest() {
  if (selfTestBusy.value || contentBusy.value || syncProgress.value) return;
  if (!characterId.value || !ownerName.value.trim() || !inboxCode.value) {
    selfTestStage.value = "error";
    selfTestStatus.value = "请先选择并同步伙伴，填写你的名字";
    return;
  }
  try {
    await onOwnerNameChange();
  } catch {
    selfTestStage.value = "error";
    selfTestStatus.value = "名字保存失败，请重试";
    return;
  }
  resetSelfTest();
  const text = `${ownerName.value.trim()}，今天也要加油哦！（测试 ${crypto.randomUUID().slice(0, 8)}）`;
  selfTestText = text;
  selfTestStage.value = "sending";
  selfTestStatus.value = "正在发送测试留言…";
  selfTestRequest = new AbortController();
  selfTestTimer = window.setTimeout(() => {
    if (!selfTestBusy.value) return;
    selfTestStage.value = "error";
    selfTestStatus.value = "本机尚未收到测试留言，请确认伙伴已同步、网络正常后重试";
    selfTestRequest?.abort();
  }, 12_000);
  try {
    await apiRequest(`/inbox/${encodeURIComponent(inboxCode.value)}/messages`, {
      method: "POST", body: { text }, signal: selfTestRequest.signal,
    });
    if (selfTestText !== text || !selfTestBusy.value) return;
    selfTestStage.value = "waiting";
    selfTestStatus.value = "已发送，等待本机接收…";
    await refreshMails();
  } catch (error) {
    if (selfTestText !== text || !selfTestBusy.value) return;
    if (selfTestTimer) window.clearTimeout(selfTestTimer);
    selfTestStage.value = "error";
    selfTestStatus.value = error instanceof Error && "code" in error && error.code === "INBOX_OFFLINE"
      ? "伙伴尚未连接留言通道，请完成同步或稍后重试"
      : "发送失败，请检查网络后重试";
  }
}

/** Finish after required setup, allowing message testing to be deferred offline. */
async function finishOnboarding(skipTest = false) {
  if ((!skipTest && selfTestStage.value !== "received") || !characterId.value || !ownerName.value.trim() || contentBusy.value || syncProgress.value) return;
  try {
    await savePetState({ onboardingComplete: true });
    await emitTo("pet", "twogether://onboarding/complete", null).catch(() => {});
    onboardingComplete.value = true;
    resetSelfTest(); activeTab.value = "pet";
  } catch {
    selfTestStatus.value = "完成状态保存失败，请重试";
  }
}

/** Refresh cross-day quiet records after the character window commits its queue. */
async function refreshNotices() {
  notices.value = await loadNotices();
  quietActive.value = isQuietTime(quietHours.value);
}

/** Persist quiet hours before asking the character window to apply the schedule. */
async function saveQuietHours() {
  quietSaving.value = true;
  quietError.value = "";
  try {
    quietHours.value = normalizeQuietHours(quietHours.value);
    await savePetState({ quietHours: quietHours.value });
    await emitTo("pet", "twogether://quiet-hours/change", null);
    await refreshNotices();
  } catch {
    quietError.value = "安静时段保存失败，请重试";
  } finally { quietSaving.value = false; }
}

/** Ask the single queue owner to clear reviewed records without discarding pending notices. */
async function clearNoticeHistory() {
  await emitTo("pet", "twogether://notices/clear", null);
}

/** Load the public counts without blocking panel settings. */
async function refreshStatistics() {
  try {
    statistics.value = await apiRequest<{ downloads: number; installs: number }>("/statistics");
  } catch {
    statistics.value = null;
  }
}

/** Read public developer contacts when opening the panel or contact page. */
async function refreshDeveloper() {
  developerStatus.value = "正在加载联系信息…";
  try {
    developer.value = await apiRequest("/content/developer");
    developerStatus.value = "";
  } catch {
    developerStatus.value = "联系信息暂不可用，请稍后重试。";
  }
}

/** Copy the configured email without requiring an external mail application. */
async function copyDeveloperEmail() {
  if (!developer.value?.email) return;
  try {
    await navigator.clipboard.writeText(developer.value.email);
    developerEmailCopied.value = true;
    window.setTimeout(() => { developerEmailCopied.value = false; }, 1500);
  } catch { developerStatus.value = "复制失败，请手动复制邮箱。"; }
}

function formatMailTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Format companion durations for the activity page. */
function formatActivityDuration(ms: number | undefined) {
  if (ms == null) return "—";
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 3600)}时${Math.floor(seconds / 60) % 60}分${seconds % 60}秒`;
}

/** Compact duration for the small app-icon tiles to avoid wrapping. */
function formatCompactDuration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours}h${minutes}m`;
  if (minutes > 0) return `${minutes}分${rest}秒`;
  return `${rest}秒`;
}

const activityCompanion = computed(() => formatActivityDuration(activityStats.value?.companionMs));
const activityActive = computed(() => {
  if (!activityStats.value) return "—";
  return activityStats.value.keyboardEnabled ? formatActivityDuration(activityStats.value.activeMs) : "需开启输入统计";
});
const activityIdle = computed(() => {
  if (!activityStats.value) return "—";
  return activityStats.value.keyboardEnabled ? formatActivityDuration(activityStats.value.idleMs) : "需开启输入统计";
});
const activityTotal = computed(() => formatActivityDuration(activityStats.value?.totalCompanionMs));
const activityInputStatus = computed(() => {
  if (activityError.value) return activityError.value;
  switch (activityStats.value?.keyboardStatus) {
    case "listening": return "统计中";
    case "permission_required": return "需授权输入监控";
    case "unavailable": return "暂不可用";
    default: return "未开启";
  }
});

/** Refresh process-wide activity totals while the companion-stats tab is open. */
async function refreshActivityStats() {
  if (activityLoading) return;
  activityLoading = true;
  try {
    activityStats.value = await invoke<ActivityStats>("get_activity_stats");
    activityError.value = "";
  } catch {
    activityError.value = "统计读取失败";
  } finally {
    activityLoading = false;
  }
}

/** Enable native key/mouse counting only after opt-in; macOS requests Input Monitoring. */
async function toggleActivityInput(event: Event) {
  const input = event.target as HTMLInputElement;
  activitySaving.value = true;
  try {
    await invoke("set_keyboard_counting", { enabled: input.checked });
    await refreshActivityStats();
  } catch {
    input.checked = activityStats.value?.keyboardEnabled ?? false;
    activityError.value = "设置保存失败";
  } finally {
    activitySaving.value = false;
  }
}

/** Enable independent foreground-app dwell tracking; names only. */
async function toggleAppUsage(event: Event) {
  const input = event.target as HTMLInputElement;
  appUsageSaving.value = true;
  try {
    await invoke("set_app_usage_counting", { enabled: input.checked });
    await refreshActivityStats();
  } catch {
    input.checked = activityStats.value?.appUsageEnabled ?? false;
    activityError.value = "软件统计设置失败";
  } finally {
    appUsageSaving.value = false;
  }
}

/** Clear today's app dwell list while keeping the opt-in. */
async function clearAppUsage() {
  appUsageSaving.value = true;
  try {
    await invoke("clear_app_usage");
    await refreshActivityStats();
    sharePreview.value = "";
    shareStatus.value = "已清空今日软件统计";
  } catch {
    activityError.value = "清空软件统计失败";
  } finally {
    appUsageSaving.value = false;
  }
}

const rankedApps = computed(() => activityStats.value?.apps ?? []);

/** Load missing shell icons for apps that have an executable path. */
async function refreshAppIcons() {
  if (iconLoading) return;
  const missing = rankedApps.value
    .map((item) => item.path || "")
    .filter((path) => path && !appIcons.value[path]);
  if (!missing.length) return;
  iconLoading = true;
  try {
    const next = { ...appIcons.value };
    await Promise.all(missing.map(async (path) => {
      try {
        const icon = await invoke<string | null>("get_app_icon", { path });
        if (icon) next[path] = icon;
      } catch { /* keep placeholder tile */ }
    }));
    appIcons.value = next;
  } finally {
    iconLoading = false;
  }
}

watch(rankedApps, () => { void refreshAppIcons(); }, { deep: true });

/**
 * Load a drawable that will not taint the export canvas.
 * Cross-origin <img> draws taint toDataURL; blob/data via fetch+ImageBitmap stay clean.
 */
async function loadShareImage(src: string): Promise<ImageBitmap | null> {
  if (!src) return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(src, { signal: controller.signal });
    if (!response.ok) return null;
    return await createImageBitmap(await response.blob());
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Draw a rounded rect with a plain-rect fallback for older WebView. */
function pathRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.rect(x, y, w, h);
}

/** Poster duration: drop trailing zero seconds for a cleaner commemorative line. */
function formatPosterDuration(ms: number | undefined) {
  if (ms == null) return "—";
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  if (minutes > 0) return `${minutes} 分钟`;
  return `${seconds} 秒`;
}

/** Warm lines for the share poster; longer ones wrap up to 2 lines. */
const SHARE_WARM_LINES = [
  "慢慢来，也很好",
  "今天也辛苦了",
  "有你在就很安心",
  "愿你被温柔以待",
  "歇一歇也没关系",
  "你已经很棒了",
  "小步向前也算前进",
  "把心放软一点",
  "今晚也要好好休息",
  "有人惦记着你",
  "再累也请记得，好好照顾自己",
  "你已经走得很远了，今晚可以歇一歇",
];

/** Pick one warm line for this poster. */
function pickShareWarmLine(quotes?: string[]) {
  const lines = quotes?.length ? quotes : SHARE_WARM_LINES;
  return lines[Math.floor(Math.random() * lines.length)] || SHARE_WARM_LINES[0];
}

/** Wrap poster copy for up to maxLines (Chinese-friendly by character). */
function wrapShareText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const forced = text.split("\n").flatMap((part) => {
    if (!part) return [] as string[];
    if (ctx.measureText(part).width <= maxWidth) return [part];
    const rows: string[] = [];
    let line = "";
    for (const character of part) {
      if (line && ctx.measureText(line + character).width > maxWidth) {
        const letters = Array.from(line);
        const carry = /[，。！？、；：…）】》」』”’]/.test(character) && letters.length > 1 ? letters.pop()! : "";
        rows.push(carry ? letters.join("") : line); line = carry;
      }
      line += character;
    }
    if (line) rows.push(line);
    return rows;
  });
  if (forced.length <= maxLines) return forced;
  const kept = forced.slice(0, maxLines);
  let last = kept[maxLines - 1].replace(/…$/, "");
  while (last && ctx.measureText(`${last}…`).width > maxWidth) last = Array.from(last).slice(0, -1).join("");
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

/** Each poster keeps the same content with its own composition and palette. */
const SHARE_POSTER_STYLES = [
  {
    id: "rose", name: "粉色陪伴", paper: "#fff8f5", tint: "#f3dce1", ink: "#2a252c", muted: "#896875", accent: "#a44465", line: "#e9c6d1",
    copy: { x: 48, width: 270, align: "left" as const, eyebrowY: 125, nameY: 170, lineHeight: 40, quoteBottom: 320, captionY: 355 },
    hero: { x: 364, y: 50, width: 356, height: 368 },
    stats: { x: 48, y: 450, width: 624 },
    apps: { y: 578, offset: 48, rowGap: 134 }, footer: { y: 934, qrSize: 74 },
  },
  {
    id: "letter", name: "薄荷信笺", paper: "#fcfffd", tint: "#e1f1e8", ink: "#29483d", muted: "#607c70", accent: "#31735a", line: "#cadfd3",
    copy: { x: 360, width: 624, align: "center" as const, eyebrowY: 426, nameY: 462, lineHeight: 36, quoteBottom: 590, captionY: 618 },
    hero: { x: 150, y: 74, width: 420, height: 326 },
    stats: { x: 48, y: 654, width: 624 },
    apps: { y: 742, offset: 38, rowGap: 106 }, footer: { y: 976, qrSize: 64 },
  },
  {
    id: "list", name: "晴空明信片", paper: "#fbfdff", tint: "#e0eff9", ink: "#2a465b", muted: "#617c8e", accent: "#306b94", line: "#c8deed",
    copy: { x: 48, width: 624, align: "left" as const, eyebrowY: 114, nameY: 154, lineHeight: 40, quoteBottom: 500, captionY: 590, captionX: 74 },
    quote: { x: 448, width: 224, top: 286 },
    hero: { x: 56, y: 224, width: 350, height: 344 },
    stats: { x: 48, y: 650, width: 624 },
    apps: { y: 734, offset: 38, rowGap: 106 }, footer: { y: 976, qrSize: 64 },
  },
  {
    id: "journal", name: "莓果手帐", paper: "#fffafb", tint: "#f9dce8", ink: "#432e37", muted: "#8b6472", accent: "#b53d6c", line: "#edc8dc",
    copy: { x: 360, width: 624, align: "center" as const, eyebrowY: 91, nameY: 132, lineHeight: 36, quoteBottom: 244, captionY: 670 },
    hero: { x: 208, y: 262, width: 330, height: 374 },
    stats: { x: 48, y: 318, width: 624, positions: [{ cx: 120, y: 318, width: 152 }, { cx: 612, y: 430, width: 152 }, { cx: 120, y: 550, width: 152 }] },
    apps: { y: 718, offset: 38, rowGap: 106 }, footer: { y: 976, qrSize: 64 },
  },
];
let lastShareStyleId = "";

/** Pick a poster layout while avoiding the previous one when alternatives remain. */
function pickSharePosterStyle(excludeId = lastShareStyleId) {
  const pool = SHARE_POSTER_STYLES.filter((item) => item.id !== excludeId);
  const choices = pool.length ? pool : SHARE_POSTER_STYLES;
  return choices[Math.floor(Math.random() * choices.length)] || SHARE_POSTER_STYLES[0];
}

/** Draw only the selected layout's background, before any text or images. */
function drawShareBackground(ctx: CanvasRenderingContext2D, style: (typeof SHARE_POSTER_STYLES)[number], width: number, height: number) {
  ctx.fillStyle = style.paper;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = style.tint;
  ctx.strokeStyle = style.line;
  ctx.lineWidth = 1;
  if (style.id === "rose") {
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(width, 0); ctx.lineTo(width, 350); ctx.lineTo(0, 410);
    ctx.closePath(); ctx.fill();
  } else if (style.id === "letter") {
    ctx.setLineDash([3, 7]);
    ctx.strokeRect(18, 14, width - 36, height - 28);
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(40, 68); ctx.lineTo(width - 40, 68); ctx.stroke();
    for (let y = 100; y < 400; y += 28) {
      ctx.beginPath(); ctx.moveTo(72, y); ctx.lineTo(width - 72, y); ctx.stroke();
    }
  } else if (style.id === "list") {
    ctx.fillRect(0, 0, width, 612);
    ctx.beginPath();
    ctx.moveTo(0, 594); ctx.quadraticCurveTo(170, 650, 360, 612); ctx.quadraticCurveTo(550, 574, width, 620); ctx.lineTo(width, 0); ctx.lineTo(0, 0);
    ctx.closePath(); ctx.fill();
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(48, 107, 148, 0.12)"; ctx.shadowBlur = 14; ctx.shadowOffsetY = 6;
    ctx.beginPath(); ctx.moveTo(38, 218); ctx.lineTo(392, 198); ctx.lineTo(420, 594); ctx.lineTo(62, 616); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = "#b9d8ea";
    ctx.beginPath(); ctx.moveTo(162, 198); ctx.lineTo(260, 192); ctx.lineTo(266, 214); ctx.lineTo(168, 220); ctx.closePath(); ctx.fill();
  } else {
    ctx.setLineDash([2, 7]);
    ctx.beginPath(); ctx.moveTo(26, 82); ctx.lineTo(26, 946); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = style.tint; ctx.lineWidth = 7; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(280, 146); ctx.quadraticCurveTo(360, 156, 440, 144); ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(230, 250); ctx.lineTo(204, 254); ctx.lineTo(202, 280); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(518, 648); ctx.lineTo(544, 644); ctx.lineTo(546, 618); ctx.stroke();
    ctx.lineCap = "butt";
  }
}

/** Build one randomly selected 2:3 poster and keep that PNG for saving. */
async function buildShareImage() {
  if (shareBusy.value) return;
  if (!activityStats.value) {
    shareStatus.value = "统计尚未就绪";
    return;
  }
  shareBusy.value = true;
  shareStatus.value = "正在生成…";
  try {
    void refreshAppIcons();
    if (!developer.value) await refreshDeveloper().catch(() => {});
    if (!appVersion.value) appVersion.value = await getVersion().catch(() => "");
    const partner = characterChoices.value.find((item) => item.id === characterId.value);
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 1080;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      shareStatus.value = "无法生成分享图";
      return;
    }
    const W = canvas.width;
    const H = canvas.height;
    const warm = pickShareWarmLine(partner?.shareQuotes);
    const style = pickSharePosterStyle();
    lastShareStyleId = style.id;
    const { copy, hero } = style;
    const downloadUrl = sayPageBase.replace(/\/$/, "");
    const name = partner?.label || "未选择伙伴";

    drawShareBackground(ctx, style, W, H);

    const logo = await loadShareImage(logoUrl);
    let brandX = 40;
    if (logo) {
      const logoH = 28;
      const logoW = Math.max(1, Math.round((logo.width / logo.height) * logoH));
      ctx.drawImage(logo, 40, 30, logoW, logoH);
      logo.close();
      brandX = 40 + logoW + 12;
    }
    ctx.fillStyle = style.ink;
    ctx.font = "700 19px Microsoft YaHei, sans-serif";
    ctx.fillText("TwoGether", brandX, 50);
    ctx.fillStyle = style.muted;
    ctx.font = "500 13px Microsoft YaHei, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(new Date().toLocaleDateString("zh-CN"), W - 40, 50);
    ctx.textAlign = copy.align;
    ctx.fillStyle = style.muted;
    ctx.font = "600 20px Microsoft YaHei, sans-serif";
    ctx.fillText("今日陪伴记录", copy.x, copy.eyebrowY);

    ctx.fillStyle = style.ink;
    ctx.font = "800 30px Microsoft YaHei, sans-serif";
    const nameLines = wrapShareText(ctx, name, copy.width, 2);
    let textY = copy.nameY;
    for (const line of nameLines) {
      ctx.fillText(line, copy.x, textY);
      textY += copy.lineHeight;
    }
    ctx.fillStyle = style.accent;
    const quote = style.quote ?? { x: copy.x, width: copy.width, top: textY };
    const quoteTop = quote.top;
    let quoteSize = 24;
    let warmLines: string[] = [];
    // Fit the complete quote into the selected composition's reserved text area.
    for (; quoteSize >= 1; quoteSize -= 0.5) {
      ctx.font = `700 ${quoteSize}px Microsoft YaHei, sans-serif`;
      warmLines = wrapShareText(ctx, `“${warm}”`, quote.width, Infinity);
      if (warmLines.length * quoteSize * 1.5 <= copy.quoteBottom - quoteTop && warmLines.every((line) => ctx.measureText(line).width <= quote.width)) break;
    }
    if (quoteSize < 1) throw new Error("语录过长，无法在当前分享图完整显示");
    textY = quoteTop + quoteSize;
    for (const line of warmLines) {
      ctx.fillText(line, quote.x, textY);
      textY += quoteSize * 1.5;
    }

    textY = copy.captionY;
    ctx.fillStyle = style.muted;
    ctx.font = "400 16px Microsoft YaHei, sans-serif";
    ctx.fillText("今天也在身边陪着你", copy.captionX ?? copy.x, textY);

    const localFrame = characterId.value
      ? getAction(getDefaultAction(characterId.value), characterId.value).frames[0]
      : "";
    const preview = localFrame || partner?.preview || "";
    if (preview) {
      const image = await loadShareImage(preview);
      if (image) {
        const scale = Math.min(hero.width / image.width, hero.height / image.height);
        const drawW = Math.max(1, Math.round(image.width * scale));
        const drawH = Math.max(1, Math.round(image.height * scale));
        ctx.save();
        ctx.shadowColor = "rgba(115, 55, 77, 0.18)";
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 8;
        ctx.drawImage(image, hero.x + Math.round((hero.width - drawW) / 2), hero.y + Math.round((hero.height - drawH) / 2), drawW, drawH);
        ctx.restore();
        image.close();
      } else {
        ctx.fillStyle = style.muted;
        ctx.font = "400 16px Microsoft YaHei, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("形象加载失败", hero.x + hero.width / 2, hero.y + hero.height / 2);
        ctx.textAlign = "left";
      }
    } else {
      ctx.fillStyle = style.muted;
      ctx.font = "400 16px Microsoft YaHei, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("暂无伙伴形象", hero.x + hero.width / 2, hero.y + hero.height / 2);
      ctx.textAlign = "left";
    }

    const qrSize = style.footer.qrSize;
    const cols = 5;
    const iconSize = 48;
    const gapX = 62;
    const rowGap = style.apps.rowGap;
    const durationH = 24;
    const blurbY = H - 24;
    const allApps = activityStats.value.appUsageEnabled ? rankedApps.value : [];
    const slotCount = 10;
    const needMore = allApps.length > slotCount;
    const appSlots = needMore ? slotCount - 1 : Math.min(allApps.length, slotCount);
    const visibleApps = allApps.slice(0, appSlots);
    const overflow = Math.max(0, allApps.length - visibleApps.length);
    const cells: Array<{ kind: "app"; item: (typeof visibleApps)[number] } | { kind: "more"; count: number }> = visibleApps.map((item) => ({ kind: "app", item }));
    if (overflow > 0) cells.push({ kind: "more", count: overflow });

    let y = style.stats.y;
    ctx.textAlign = "center";
    const today = formatPosterDuration(activityStats.value.companionMs);
    const input = activityStats.value.keyboardEnabled
      ? `${(activityStats.value.keyPresses + activityStats.value.mouseClicks).toLocaleString("zh-CN")} 次`
      : "未开启";
    const stats = [
      { label: "今日陪伴", value: today },
      { label: "今日操作", value: input },
      { label: "连续陪伴", value: `${activityStats.value.streakDays} 天` },
    ];
    const statsY = y;
    const colW = style.stats.width / 3;
    ctx.textAlign = "center";
    stats.forEach((item, index) => {
      const position = style.stats.positions?.[index];
      const cx = position?.cx ?? style.stats.x + colW * index + colW / 2;
      const rowY = position?.y ?? statsY;
      const valueWidth = position?.width ?? colW;
      if (position || index > 0) {
        ctx.strokeStyle = style.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (position) {
          ctx.moveTo(cx - valueWidth / 2, rowY + 60); ctx.quadraticCurveTo(cx, rowY + 66, cx + valueWidth / 2, rowY + 58);
        } else {
          ctx.moveTo(style.stats.x + colW * index, statsY - 18); ctx.lineTo(style.stats.x + colW * index, statsY + 50);
        }
        ctx.stroke();
      }
      ctx.fillStyle = style.muted;
      ctx.font = "400 18px Microsoft YaHei, sans-serif";
      ctx.fillText(item.label, cx, rowY);
      ctx.fillStyle = style.accent;
      ctx.font = "700 25px Microsoft YaHei, sans-serif";
      for (let size = 24; ctx.measureText(item.value).width > valueWidth - 24 && size >= 14; size -= 1) ctx.font = `700 ${size}px Microsoft YaHei, sans-serif`;
      ctx.fillText(item.value, cx, rowY + 45);
    });

    y = style.apps.y;
    ctx.textAlign = "left";
    ctx.fillStyle = style.ink;
    ctx.font = "700 18px Microsoft YaHei, sans-serif";
    ctx.fillText("今日软件使用统计", 48, y);
    const iconY = y + style.apps.offset;
    const gridW = cols * iconSize + (cols - 1) * gapX;
    const gridLeft = Math.round((W - gridW) / 2);
    const iconImages = await Promise.all(visibleApps.map((item) => {
      const src = item.path ? appIcons.value[item.path] : "";
      return src ? loadShareImage(src) : null;
    }));
    if (!cells.length) {
      ctx.fillStyle = style.muted;
      ctx.font = "400 16px Microsoft YaHei, sans-serif";
      ctx.fillText(activityStats.value.appUsageEnabled ? "今天还没有软件使用记录" : "软件统计未开启", 48, iconY + 24);
    }
    for (let i = 0; i < cells.length; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = gridLeft + col * (iconSize + gapX);
      const cellY = iconY + row * rowGap;
      const cx = x + iconSize / 2;
      const cy = cellY + iconSize / 2;
      const entry = cells[i];
      if (entry.kind === "more") {
        ctx.textAlign = "center";
        ctx.fillStyle = style.accent;
        ctx.font = "700 16px Microsoft YaHei, sans-serif";
        ctx.fillText(`+${entry.count}`, cx, cy + 6);
        continue;
      }
      const image = iconImages[i];
      if (image) {
        const scale = Math.min(iconSize / image.width, iconSize / image.height);
        const drawW = image.width * scale, drawH = image.height * scale;
        ctx.drawImage(image, x + (iconSize - drawW) / 2, cellY + (iconSize - drawH) / 2, drawW, drawH);
        image.close();
      } else {
        ctx.fillStyle = style.tint;
        pathRoundRect(ctx, x, cellY, iconSize, iconSize, 8);
        ctx.fill();
        ctx.fillStyle = style.muted;
        ctx.font = "600 20px Microsoft YaHei, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(Array.from(entry.item.name)[0] || "·", cx, cy + 7);
      }
      ctx.textAlign = "center";
      ctx.fillStyle = style.muted;
      ctx.font = "600 14px Microsoft YaHei, sans-serif";
      ctx.fillText(formatCompactDuration(entry.item.ms), cx, cellY + iconSize + durationH);
    }

    const footerY = style.footer.y;
    const qrDataUrl = await QRCode.toDataURL(downloadUrl, {
      width: qrSize * 2,
      margin: 2,
      color: { dark: "#5a4a52", light: "#ffffff" },
    });
    const qr = await loadShareImage(qrDataUrl);
    const devName = developer.value?.name || "—";
    const devEmail = developer.value?.email || "邮箱暂不可用";
    const ver = `v${appVersion.value || "—"}`;
    let nameLine = devName;
    let subLine = `${devEmail} · ${ver}`;
    const footerGap = 18;
    const textMax = W - 96 - qrSize - footerGap;
    ctx.font = "700 16px Microsoft YaHei, sans-serif";
    while (nameLine.length > 1 && ctx.measureText(nameLine).width > textMax) nameLine = `${nameLine.slice(0, -2)}…`;
    ctx.font = "400 14px Microsoft YaHei, sans-serif";
    while (subLine.length > 8 && ctx.measureText(subLine).width > textMax) subLine = `${subLine.slice(0, -2)}…`;
    ctx.font = "700 16px Microsoft YaHei, sans-serif";
    const nameW = ctx.measureText(nameLine).width;
    ctx.font = "400 14px Microsoft YaHei, sans-serif";
    const subW = ctx.measureText(subLine).width;
    const footerW = qrSize + footerGap + Math.max(nameW, subW);
    const footerLeft = Math.round((W - footerW) / 2);
    if (qr) {
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      pathRoundRect(ctx, footerLeft - 4, footerY - 4, qrSize + 8, qrSize + 8, 6);
      ctx.fill();
      ctx.drawImage(qr, footerLeft, footerY, qrSize, qrSize);
      qr.close();
    }
    const textX = footerLeft + qrSize + footerGap;
    const textMidY = footerY + Math.round(qrSize / 2);
    ctx.textAlign = "left";
    ctx.fillStyle = style.ink;
    ctx.font = "700 16px Microsoft YaHei, sans-serif";
    ctx.fillText(nameLine, textX, textMidY - 8);
    ctx.fillStyle = style.muted;
    ctx.font = "400 14px Microsoft YaHei, sans-serif";
    ctx.fillText(subLine, textX, textMidY + 20);

    ctx.textAlign = "center";
    ctx.fillStyle = style.accent;
    ctx.font = "600 14px Microsoft YaHei, sans-serif";
    ctx.fillText("TwoGether · 桌面里的陪伴伙伴，把今天的温柔留下来", W / 2, blurbY);

    sharePreview.value = canvas.toDataURL("image/png");
    shareStatus.value = `已生成${style.name}预览，可保存后发朋友圈`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    shareStatus.value = `生成失败：${message || "未知错误"}`;
  } finally {
    shareBusy.value = false;
  }
}

/** Save the PNG through the system dialog so it can be posted to Moments. */
async function downloadShareImage() {
  if (!sharePreview.value) {
    shareStatus.value = "请先生成分享图";
    return;
  }
  try {
    const path = await invoke<string>("save_share_image", { dataUrl: sharePreview.value });
    shareStatus.value = `已保存：${path}（可发朋友圈）`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    shareStatus.value = message.includes("取消") ? "已取消保存" : `保存失败：${message}`;
  }
}

/** Poll activity only on the dedicated tab to avoid background IPC noise. */
function syncActivityPolling() {
  if (activeTab.value === "activity") {
    void refreshActivityStats();
    if (!activityTimer) activityTimer = window.setInterval(refreshActivityStats, 1000);
    return;
  }
  if (activityTimer) {
    window.clearInterval(activityTimer);
    activityTimer = undefined;
  }
}

watch(activeTab, syncActivityPolling);

async function onClearMails() {
  await clearMails();
  mails.value = [];
  await emitInboxMail(0);
}

onMounted(async () => {
  await loadDesktopUser();
  void connectDesktopUser().catch(() => {});
  await restoreApplicationResults();
  unlistenResults = await listen("twogether://applications/updated", () => { void restoreApplicationResults(); void refreshDiscovery(); });
  void syncApplicationResults().catch(() => {});
  void refreshStatistics();
  void refreshDeveloper();
  const state = await loadPetState();
  reportUsage.value = state.reportUsage;
  unlistenUpdate = await listen<UpdateProgress>(EVENT_UPDATE_PROGRESS, ({ payload }) => { updateProgress.value = payload; });
  await emitTo("pet", EVENT_UPDATE_QUERY, null);
  quietHours.value = state.quietHours;
  unlistenNotices = await listen(EVENT_NOTICE_QUEUE, () => { void refreshNotices(); });
  await refreshNotices();
  quietTimer = window.setInterval(() => { quietActive.value = isQuietTime(quietHours.value); }, 1000);
  characterId.value = state.characterId;
  scale.value = Math.min(1, Math.max(0.1, state.scale || 1));
  playbackSpeed.value = state.playbackSpeed ?? PLAYBACK_SPEED_DEFAULT;
  clickThrough.value = state.clickThrough;
  alwaysOnTop.value = state.alwaysOnTop ?? true;
  ownerName.value = state.ownerName ?? "";
  nicknameDraft.value = ownerName.value || desktopUser.value?.nickname || "";
  onboardingComplete.value = state.onboardingComplete;
  if (!state.onboardingComplete) activeTab.value = "characters";
  panelReady.value = true;
  reminders.value = normalizeReminders(state.reminders);
  holidayGreeting.value = normalizeHolidayGreeting(state.holidayGreeting);
  updateMode.value = state.updateMode;
  appVersion.value = await getVersion().catch(() => "");
  unlistenMail = await onInboxMail(() => {
    void refreshMails();
  });
  unlistenInboxList = await listen(EVENT_INBOX_LIST, () => {
    if (onboardingComplete.value) activeTab.value = "inbox";
    void refreshMails();
  });
  await refreshMails();
  try {
    autoStart.value = await isAutostartEnabled();
  } catch {
    autoStart.value = false;
  }
  await restoreContent("");
  await refreshCacheUsage();
  unlistenActionError = await listen<string>("twogether://action/error", ({ payload }) => { actionError.value = payload; });
  unlistenProgress = await listen<ContentProgress | null>("twogether://content/progress", ({ payload }) => {
    remoteContentProgress.value = payload?.characterId === characterId.value ? payload : null;
  });
  void syncContent("").then(() => {
    void refreshDiscovery();
    if (!ownerName.value && desktopUser.value?.nickname) {
      nicknameDraft.value = desktopUser.value.nickname;
      ownerName.value = nicknameDraft.value;
      void savePetState({ ownerName: ownerName.value });
    }
    contentStatus.value = characterId.value ? "" : "请选择一个角色";
  }).catch(() => {
    contentStatus.value = "角色列表加载失败，请稍后重试";
    void refreshDiscovery();
  });
  unlistenContent = await listen<{ updated: boolean }>("twogether://content/updated", async ({ payload }) => {
    void refreshDiscovery();
    await restoreContent("");
    failedPreviews.value = {};
    if (characterId.value && !getCharacters().some((item) => item.id === characterId.value)) characterId.value = "";
    contentStatus.value = characterId.value ? payload.updated ? "伙伴资源已更新" : "所选角色已同步" : "请选择一个角色";
  });
  discoveryTimer = window.setInterval(() => { if (activeTab.value === "characters" && document.visibilityState === "visible") void refreshDiscovery(); }, 30_000);
});

/** Update the automatic user's nickname and the desktop's existing greeting name together. */
async function updateNickname() {
  if (nicknameBusy.value) return;
  nicknameBusy.value = true;
  nicknameStatus.value = "";
  try {
    await saveNickname(nicknameDraft.value);
    ownerName.value = desktopUser.value?.nickname ?? "";
    await onOwnerNameChange();
    nicknameStatus.value = "昵称已保存";
  } catch (error) {
    nicknameStatus.value = error instanceof Error ? error.message : "昵称保存失败";
  } finally { nicknameBusy.value = false; }
}

/** Copy only the public user code used for administrator lookup. */
async function copyUserCode() {
  if (!desktopUser.value?.code) return;
  try {
    await navigator.clipboard.writeText(desktopUser.value.code);
    userCodeCopied.value = true;
    window.setTimeout(() => { userCodeCopied.value = false; }, 1500);
  } catch { nicknameStatus.value = "复制失败，请手动选择用户码"; }
}

onUnmounted(() => {
  unlistenResults?.();
  resetSelfTest();
  unlistenUpdate?.();
  unlistenNotices?.();
  if (quietTimer) window.clearInterval(quietTimer);
  if (discoveryTimer) window.clearInterval(discoveryTimer);
  if (activityTimer) window.clearInterval(activityTimer);
  unlistenContent?.();
  unlistenProgress?.();
  unlistenActionError?.();
  unlistenMail?.();
  unlistenInboxList?.();
});

/** Keep the greeting name and profile nickname in sync; retain local edits offline. */
async function onOwnerNameChange() {
  const name = ownerName.value.trim().slice(0, 20);
  const previous = (await loadPetState()).ownerName;
  ownerName.value = name;
  await savePetState({ ownerName: name });
  nicknameDraft.value = name;
  if (name !== previous) {
    resetSelfTest();
    if (name) await emitTo("pet", EVENT_OWNER_NAME, { name });
  }
  if (name && name !== desktopUser.value?.nickname) {
    try {
      await saveNickname(name);
      nicknameStatus.value = "昵称已保存";
    } catch {
      nicknameStatus.value = "名字已保存在本机，昵称同步失败，请联网后重试保存";
    }
  }
}

async function triggerAction(actionId: ActionId) {
  await emitAction(actionId);
}

/** Load the selected character before saving it; retain the previous selection on failure. */
async function onCharacterChange() {
  resetSelfTest();
  contentBusy.value = true;
  let previous = "";
  try {
    previous = (await loadPetState()).characterId;
    if (!await restoreContent(characterId.value)) {
      contentBusy.value = false;
      if (!await refreshContent(false)) { characterId.value = previous; return; }
      contentBusy.value = true;
    }
    await savePetState({ characterId: characterId.value });
    await emitCharacter(characterId.value);
    contentStatus.value = "已切换伙伴";
  } catch (error) {
    characterId.value = previous;
    contentStatus.value = error instanceof Error ? error.message : "切换失败，请重试";
  } finally {
    contentBusy.value = false;
    await refreshCacheUsage();
  }
}

async function onScaleChange() {
  const next = Math.min(1, Math.max(0.1, Number(scale.value) || 1));
  scale.value = next;
  await emitScale(next);
  await savePetState({ scale: next });
}

async function onPlaybackSpeedChange() {
  const next = Math.min(PLAYBACK_SPEED_MAX, Math.max(PLAYBACK_SPEED_MIN, Math.round(Number(playbackSpeed.value) || PLAYBACK_SPEED_DEFAULT)));
  playbackSpeed.value = next;
  await emitPlaybackSpeed(next);
  await savePetState({ playbackSpeed: next });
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

/** Save the selected update installation mode. */
async function onUpdateModeChange() {
  await savePetState({ updateMode: updateMode.value });
}

/** Run a user-requested update check and show its outcome. */
async function onCheckUpdate() {
  if (updateBusy.value) return;
  updateProgress.value = { ...EMPTY_UPDATE_PROGRESS, stage: "checking" };
  try {
    await emitTo("pet", EVENT_UPDATE_REQUEST, null);
  } catch {
    updateProgress.value = { ...EMPTY_UPDATE_PROGRESS, stage: "error", error: "无法启动检查，请重试" };
  }
}

/** Format real byte counts even when the update server omits its total size. */
function updateBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function persistReminders() {
  const next = normalizeReminders(reminders.value);
  reminders.value = next;
  await savePetState({ reminders: next });
  await emitReminders(next);
}

/** 保存节日祝福设置并通知角色窗口按新设置重新检查。 */
async function persistHolidayGreeting() {
  const next = normalizeHolidayGreeting(holidayGreeting.value);
  holidayGreeting.value = next;
  await savePetState({ holidayGreeting: next });
  await emitTo("pet", "twogether://holiday-greeting/change", null);
}

/** 添加本机自定义节日（公历 MM-DD，每年重复）。 */
async function addHolidayFestival() {
  const name = holidayDraft.value.name.trim().slice(0, 20);
  const date = holidayDraft.value.date.trim();
  if (!name || !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) {
    holidayError.value = "请输入节日名称和 MM-DD 格式的公历日期";
    return;
  }
  holidayGreeting.value.customFestivals.push({
    id: createLocalHolidayId(),
    name,
    date,
    greeting: holidayDraft.value.greeting.trim().slice(0, 600),
  });
  holidayDraft.value = { name: "", date: "", greeting: "" };
  holidayError.value = "";
  await persistHolidayGreeting();
}

/** 删除本机自定义节日。 */
async function removeHolidayFestival(id: string) {
  holidayGreeting.value.customFestivals = holidayGreeting.value.customFestivals.filter((item) => item.id !== id);
  await persistHolidayGreeting();
}

/** Persist the independent usage-reporting preference without changing local statistics. */async function onReportingChange(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked;
  reportingBusy.value = true;
  reportingStatus.value = "";
  try {
    await savePetState({ reportUsage: enabled });
    reportUsage.value = enabled;
  } catch {
    reportingStatus.value = "设置保存失败，请重试";
  } finally {
    (event.target as HTMLInputElement).checked = reportUsage.value;
    reportingBusy.value = false;
  }
}

/** Remove a built-in reminder permanently from local settings. */
async function removePresetReminder(id: ReminderPresetId) {
  reminders.value.presets = reminders.value.presets.filter((item) => item.id !== id);
  await persistReminders();
}

/** Add an interval reminder for the selected weekdays. */
async function addCustomReminder() {
  const text = customDraft.value.trim().slice(0, 40);
  if (!text || !customWeekdays.value.length) return;
  reminders.value.customs.push({
    id: createReminderId(),
    text,
    enabled: true,
    intervalMin: clampInterval(customInterval.value),
    weekdays: [...customWeekdays.value],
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
  if (scheduledRepeat.value === "weekly" && !scheduledWeekdays.value.length) {
    scheduledError.value = "请选择重复日期";
    return;
  }
  reminders.value.scheduled.push({
    id: createReminderId(),
    text,
    enabled: true,
    at: new Date(at).toISOString(),
    repeat: scheduledRepeat.value,
    weekdays: [...scheduledWeekdays.value],
  });
  scheduledDraft.value = "";
  scheduledAt.value = "";
  scheduledError.value = "";
  await persistReminders();
}

/** Describe the next occurrence of this reminder without sharing another reminder's dates. */
function scheduledSummary(item: ScheduledReminder): string {
  const next = nextScheduledAt(item);
  if (!item.enabled) return "已暂停";
  if (next === null) return item.repeat === "weekly" ? "未选择重复日期" : "已过期";
  return `下次 ${new Date(next).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}

/** Save an edited local start date and clock time in the existing UTC storage format. */
async function onScheduledTimeChange(item: ScheduledReminder, event: Event) {
  const at = Date.parse((event.target as HTMLInputElement).value);
  if (!Number.isFinite(at)) return;
  item.at = new Date(at).toISOString();
  await persistReminders();
}

/** Format a stored instant for the local datetime input. */
function localDateTime(at: string): string {
  const date = new Date(at);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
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

/** Open the public message page in the system browser (Tauri blocks target=_blank). */
async function openSharePage() {
  if (!shareUrl.value) return;
  await openUrl(shareUrl.value);
}
</script>

<template>
  <main v-if="panelReady" class="panel" :class="{ 'setup-panel': !onboardingComplete }">
    <aside v-if="onboardingComplete" class="sidebar">
      <a class="brand" href="#" @click.prevent="activeTab = 'pet'">
        <img :src="logoUrl" alt="" />
        <span><strong>TwoGether</strong><small>你的小小陪伴</small></span>
      </a>
      <nav aria-label="控制面板分区">
        <button v-for="tab in tabs" :key="tab.id" type="button" :class="{ selected: activeTab === tab.id }" :aria-current="activeTab === tab.id ? 'page' : undefined" :aria-label="tab.label" :title="tab.label" @click="activeTab = tab.id; if (tab.id === 'about') refreshDeveloper()">
          <component :is="tab.icon" :size="18" aria-hidden="true" />
          <span>{{ tab.label }}</span>
          <em v-if="tab.id === 'inbox' && unreadCount">{{ unreadCount }}</em>
        </button>
      </nav>
      <div class="sidebar-bottom">
        <button v-if="updateBusy || updateProgress.stage === 'error'" type="button" class="update-summary" @click="activeTab = 'settings'">{{ updateBusy ? updateStatus : '更新失败，点击重试' }}</button>
        <div class="online"><i /> 陪你度过今天</div>
        <p>下载 {{ statistics?.downloads ?? "—" }} · 安装 {{ statistics?.installs ?? "—" }}</p>
        <span>v{{ appVersion || "—" }}{{ IS_TEST_BUILD ? ' · 测试版' : '' }}</span>
      </div>
    </aside>

    <div class="workspace">
      <header class="page-header">
        <div><p>{{ IS_TEST_BUILD ? 'TwoGether Dev' : 'TwoGether' }} / {{ onboardingComplete ? '控制面板' : '初次见面' }}</p><h1>{{ onboardingComplete ? tabs.find((tab) => tab.id === activeTab)?.label : '一起开始陪伴' }}</h1></div>
        <button v-if="onboardingComplete" type="button" class="icon-button visibility" :title="petVisible ? '隐藏伙伴' : '显示伙伴'" :aria-label="petVisible ? '隐藏伙伴' : '显示伙伴'" @click="togglePetVisible">
          <Eye v-if="petVisible" :size="19" /><EyeOff v-else :size="19" />
        </button>
      </header>

      <div v-if="onboardingComplete && contentNotice" class="resource-notice" role="status">
        <Bell :size="16" />
        <button type="button" class="resource-notice-link" @click="activeTab = 'characters'">{{ contentNotice.text }}</button>
        <button type="button" class="icon-button" title="关闭资源更新提示" aria-label="关闭资源更新提示" @click="dismissContentNotice().catch(() => { contentStatus = '提示关闭失败，请重试'; })"><X :size="16" /></button>
      </div>
      <div v-if="onboardingComplete && applicationResults.length" class="application-results" aria-label="授权审核结果" aria-live="polite">
        <article v-for="item in applicationResults" :key="`${item.id}:${item.reviewedAt}`" class="application-result">
          <div><strong>{{ item.characterName }} · {{ item.status === 'approved' ? '申请已通过' : '申请未通过' }}</strong><p v-if="item.reviewNote">{{ item.reviewNote }}</p></div>
          <button type="button" class="button" @click="viewApplicationResult(item)">查看伙伴</button>
          <button type="button" class="icon-button" title="标记已读" aria-label="标记审核结果已读" @click="readApplicationResult(item)"><Check :size="16" /></button>
        </article>
      </div>

      <div v-show="activeTab === 'characters'" class="page-content">
        <section v-if="!onboardingComplete" class="section onboarding">
          <div class="section-heading"><h2>初次见面</h2><span class="tag mint">{{ selfTestStage === 'received' ? '已收到心意' : '一起开始陪伴' }}</span></div>
          <ol class="onboarding-steps" aria-label="首次使用进度">
            <li :class="{ done: onboardingStep > 1 }"><Check v-if="onboardingStep > 1" :size="14" /><span v-else>1</span> 选择伙伴</li>
            <li :class="{ done: onboardingStep > 2 }"><Check v-if="onboardingStep > 2" :size="14" /><span v-else>2</span> 填写名字</li>
            <li :class="{ done: selfTestStage === 'received' }"><Check v-if="selfTestStage === 'received'" :size="14" /><span v-else>3</span> 测试留言</li>
          </ol>
          <p v-if="onboardingStep === 1" class="status">{{ selectedPartner ? `已选择 ${selectedPartner.label}` : '先选一位想陪伴你的伙伴' }}</p>
          <label v-if="onboardingStep === 2" class="field">你的名字<input v-model="ownerName" type="text" maxlength="20" placeholder="希望伙伴怎么称呼你" @change="onOwnerNameChange" /></label>
          <div v-if="onboardingStep < 3" class="onboarding-actions">
            <button v-if="onboardingStep > 1" type="button" class="button" @click="onboardingStep--">上一步</button>
            <button type="button" class="button primary" :disabled="contentBusy || !!syncProgress || !characterId || (onboardingStep === 2 && !ownerName.trim())" @click="advanceOnboarding">下一步</button>
          </div>
          <template v-if="onboardingStep === 3">
            <p class="status">{{ ownerName }}，给自己发一条留言吧</p>
            <p v-if="!inboxCode" class="status" role="status">{{ inboxIssueFailed ? '留言链接获取失败，请联网后重试。' : '留言链接尚未就绪，请联网后重试。' }} <button type="button" class="button" :disabled="inboxRetrying" @click="retryInboxCode"><RefreshCw :size="14" /> 重试连接</button></p>
            <div class="onboarding-actions">
              <button type="button" class="button" :disabled="selfTestBusy" @click="resetSelfTest(); onboardingStep = 2">上一步</button>
              <button type="button" class="button" :disabled="selfTestBusy || contentBusy || !!syncProgress || !ownerName.trim() || !inboxCode" @click="sendSelfTest"><Send :size="16" />{{ selfTestBusy ? '等待留言…' : selfTestStage === 'error' ? '重试测试留言' : '给自己发测试留言' }}</button>
              <button v-if="selfTestStage === 'received'" type="button" class="button primary" @click="finishOnboarding()"><Check :size="16" /> 开始陪伴</button>
              <button v-else type="button" class="button" :disabled="selfTestBusy" @click="finishOnboarding(true)">稍后测试，开始陪伴</button>
            </div>
            <p v-if="selfTestStatus" class="status" :class="{ error: selfTestStage === 'error' }" role="status">{{ selfTestStatus }}</p>
          </template>
        </section>
        <section v-show="onboardingComplete || onboardingStep === 1" class="section">
          <div class="section-heading"><h2>选择你的伙伴</h2><button type="button" class="icon-button" :title="characterId ? '同步所选角色' : '刷新角色列表'" :aria-label="characterId ? '同步所选角色' : '刷新角色列表'" :disabled="contentBusy || cacheBusy || !!syncProgress" @click="refreshContent()"><RefreshCw :size="16" :class="{ spinning: contentBusy || !!syncProgress }" /></button></div>
          <div class="character-filters"><div class="scope-tabs" role="group" aria-label="角色分类"><button v-for="scope in [{ id: 'all', label: '全部角色' }, { id: 'downloaded', label: '已下载' }, { id: 'local', label: '本地导入' }]" :key="scope.id" type="button" :aria-pressed="characterScope === scope.id" @click="characterScope = scope.id">{{ scope.label }}</button></div><input v-model="characterSearch" type="search" placeholder="搜索角色" aria-label="搜索角色" maxlength="80" /></div>
          <div v-if="syncProgress" class="content-progress" role="status" aria-live="polite">
            <div><span>{{ syncProgress.total ? `已就绪 ${syncProgress.completed} / ${syncProgress.total} 个动作` : '正在加载角色列表' }}</span><strong v-if="syncProgress.total">{{ syncProgress.percent }}%</strong></div>
            <progress :value="syncProgress.total ? syncProgress.percent : undefined" max="100" aria-label="角色同步进度"></progress>
            <p>{{ syncProgress.detail }}</p>
          </div>
          <p v-else-if="contentStatus" class="status character-status" role="status">{{ contentStatus }}</p>
          <p v-if="!characterChoices.length" class="status character-status" role="status">{{ lockedCharacters.length ? '暂无已解锁角色' : '暂无可用角色' }}</p>
          <p v-if="characterChoices.length && !filteredCharacters.length" class="status">{{ characterScope === 'downloaded' ? '暂无已下载角色' : characterScope === 'local' ? '暂无本地角色' : '没有匹配的角色' }}</p>
          <div class="character-options" role="group" aria-label="角色选择">
            <article v-for="choice in visibleCharacters" :key="choice.id" class="character-option" :class="{ selected: characterId === choice.id }">
              <button type="button" class="character-select" :aria-label="`使用${choice.label}`" :aria-pressed="characterId === choice.id" :disabled="contentBusy || cacheBusy || !!syncProgress || !!characterTask" @click="selectCharacter(choice.id)">
              <div class="portrait"><img v-if="choice.preview && !failedPreviews[choice.preview]" :src="choice.preview" :alt="`${choice.label}默认动作第一帧`" loading="lazy" @error="failedPreviews[choice.preview] = true" /><span v-else class="preview-unavailable">预览暂不可用</span></div>
              <div class="character-caption"><span>{{ choice.label }}</span><Check v-if="characterId === choice.id" :size="16" /></div>
              </button>
              <div v-if="characterScope !== 'local'" class="character-download"><span>{{ characterId === choice.id ? '使用中' : characterDownloads[choice.id]?.ready ? '可离线使用' : '未下载' }} · {{ characterDownloads[choice.id]?.cached ?? 0 }}/{{ characterDownloads[choice.id]?.total ?? 0 }}</span><div class="character-tools"><button type="button" class="icon-button" :title="characterDownloads[choice.id]?.cached === characterDownloads[choice.id]?.total ? '动作已全部下载' : '下载全部动作'" :aria-label="`下载${choice.label}的全部动作`" :disabled="contentBusy || cacheBusy || !!syncProgress || !!characterTask || (!!characterDownloads[choice.id] && characterDownloads[choice.id].cached === characterDownloads[choice.id].total)" @click="manageCharacterDownload(choice.id)"><Download :size="15" /></button><button v-if="characterDownloads[choice.id]?.cached" type="button" class="icon-button danger" title="移除下载（当前伙伴请先切换）" :aria-label="`移除${choice.label}的下载`" :disabled="characterId === choice.id || contentBusy || cacheBusy || !!syncProgress || !!characterTask" @click="manageCharacterDownload(choice.id, true)"><Trash2 :size="15" /></button></div></div>
            </article>
          </div>
          <div v-if="characterPages > 1" class="character-pagination"><span>共 {{ filteredCharacters.length }} 个 · {{ characterPage + 1 }} / {{ characterPages }} 页</span><button type="button" class="button" :disabled="characterPage === 0" @click="characterPage--">上一页</button><button type="button" class="button" :disabled="characterPage + 1 >= characterPages" @click="characterPage++">下一页</button></div>
          <div v-if="characterScope === 'all' && lockedCharacters.length" class="access-list" aria-label="角色授权申请">
            <article v-for="choice in lockedCharacters" :key="choice.id" class="access-row">
              <LockKeyhole :size="18" class="access-lock" />
              <div class="access-copy"><strong>{{ choice.name }}</strong><span class="status">{{ accessStatusNames[choice.status] || '可申请' }}</span><p v-if="choice.reviewNote" class="status review-copy">{{ choice.reviewNote }}</p></div>
              <button v-if="choice.accessMode === 'request' && choice.status !== 'disabled'" type="button" class="button" :disabled="choice.status === 'pending' || accessBusy || !discoveryReady" @click="openApplication(choice)"><Send :size="14" />{{ choice.status === 'pending' ? '待审核' : choice.status === 'rejected' || choice.status === 'revoked' ? '重新申请' : '申请使用' }}</button>
            </article>
          </div>
          <form v-if="characterScope === 'all'" class="invitation-form" @submit.prevent="resolveInvitation"><label class="field">角色邀请码<input v-model="inviteDraft" maxlength="35" autocomplete="off" spellcheck="false" placeholder="TG-…" :disabled="accessBusy" /></label><button type="submit" class="button" :disabled="accessBusy || !inviteDraft.trim()"><Plus :size="16" />{{ accessBusy ? '处理中…' : '添加邀请角色' }}</button></form>
          <p v-if="accessStatus" class="status" role="status">{{ accessStatus }}</p>
          <p v-if="discoveryStatus" class="status" role="status">{{ discoveryStatus }}</p>
        </section>
        <LocalCharacters v-if="characterScope === 'local' && (onboardingComplete || onboardingStep === 1)" @changed="onLocalCharactersChange" />
      </div>
      <div v-show="onboardingComplete && activeTab === 'pet'" class="page-content">
        <section class="section current-partner"><div class="section-heading"><h2>{{ selectedPartner?.label || '尚未选择伙伴' }}</h2><button type="button" class="button" @click="activeTab = 'characters'"><Users :size="16" />管理角色</button></div><img v-if="selectedPartner?.preview" :src="selectedPartner.preview" alt="当前伙伴" /><p v-else class="status">在角色管理中选择你的伙伴</p></section>
        <section class="section">
          <div class="section-heading"><h2>小小互动</h2></div>
          <p v-if="actionError" class="status" role="alert">{{ actionError }}</p>
          <div class="action-list">
            <button v-for="item in availableActions" :key="item.actionId" type="button" class="action-button" @click="triggerAction(item.actionId)">
              <Hand v-if="item.actionId === 'wave'" :size="20" />
              <Heart v-else-if="item.actionId === 'heart'" :size="20" />
              <Smile v-else :size="20" />
              <span>{{ item.label }}</span>
            </button>
          </div>
        </section>
        <section class="section">
          <div class="section-heading"><h2>桌面上的模样</h2></div>
          <label class="slider-row"><span>角色大小</span><input v-model.number="scale" type="range" min="0.1" max="1" step="0.05" @change="onScaleChange" /><output>{{ Math.round(scale * 100) }}%</output></label>
          <label class="slider-row"><span>播放速度</span><input v-model.number="playbackSpeed" type="range" :min="PLAYBACK_SPEED_MIN" :max="PLAYBACK_SPEED_MAX" step="1" @change="onPlaybackSpeedChange" /><output>{{ playbackSpeed }}%</output></label>
          <label class="setting-row"><span>窗口置顶</span><input v-model="alwaysOnTop" class="toggle" type="checkbox" @change="onAlwaysOnTopChange" /></label>
          <label class="setting-row"><span>鼠标穿透</span><input v-model="clickThrough" class="toggle" type="checkbox" @change="onClickThroughChange" /></label>
        </section>
      </div>

      <div v-show="activeTab === 'reminders'" class="page-content">
        <section class="section">
          <div class="section-heading"><h2>安静陪伴</h2><span class="tag" :class="{ mint: !quietActive }">{{ quietActive ? '勿扰中' : '正常提醒' }}</span></div>
          <label class="setting-row"><span>启用安静时段</span><input v-model="quietHours.enabled" class="toggle" type="checkbox" :disabled="quietSaving" @change="saveQuietHours" /></label>
          <div class="quiet-clock">
            <label class="field">开始时间<input v-model="quietHours.start" type="time" required :disabled="quietSaving" @change="saveQuietHours" /></label>
            <label class="field">结束时间<input v-model="quietHours.end" type="time" required :disabled="quietSaving" @change="saveQuietHours" /></label>
          </div>
          <p class="status">{{ quietHours.enabled && quietHours.start === quietHours.end ? '全天勿扰' : '按本机时间生效' }} · 暂存最近100条，结束后汇总；手动操作仍会响应</p>
          <p v-if="quietError" class="status error" role="alert">{{ quietError }}</p>
        </section>
        <section v-if="notices.pending.length || notices.history.length || notices.messages || notices.reminders" class="section">
          <div class="section-heading"><h2>暂存与勿扰记录 <span class="count">{{ notices.pending.length + notices.history.length }} 条</span></h2><button v-if="notices.history.length" type="button" class="icon-button danger" title="清空已汇总记录" aria-label="清空已汇总记录" @click="clearNoticeHistory"><Trash2 :size="16" /></button></div>
          <p v-if="notices.messages || notices.reminders" class="status">待汇总：{{ notices.messages }} 条留言、{{ notices.reminders }} 条提醒</p>
          <ul class="mail-list notice-history">
            <li v-for="item in [...notices.pending].reverse().concat(notices.history)" :key="item.id"><div class="mail-meta"><time>{{ formatMailTime(item.at) }}</time><span>{{ notices.pending.some(pending => pending.id === item.id) ? '待展示' : '已存档' }} · {{ item.kind === 'message' ? '留言' : '提醒' }}</span></div><p>{{ item.text }}</p></li>
          </ul>
        </section>
        <section class="section">
          <div class="section-heading"><h2>提醒方式</h2></div>
          <div class="notification-options">
            <label class="setting-row"><span>角色气泡</span><input v-model="reminders.notifyBubble" class="toggle" type="checkbox" @change="persistReminders" /></label>
            <label class="setting-row"><span>系统通知</span><input v-model="reminders.notifySystem" class="toggle" type="checkbox" @change="persistReminders" /></label>
          </div>
        </section>
        <section class="section">
          <div class="section-heading"><h2>日常提醒</h2><span class="count">{{ reminders.presets.length + reminders.customs.length }} 条</span></div>
          <div v-if="!reminders.presets.length && !reminders.customs.length" class="empty-state"><Bell :size="28" /><p>还没有日常提醒</p></div>
          <article v-for="preset in reminders.presets" :key="preset.id" class="reminder-item" :data-reminder="preset.id">
            <div class="reminder-top">
              <input v-model="preset.enabled" class="toggle" type="checkbox" :aria-label="`启用${preset.label}提醒`" @change="persistReminders" />
              <input v-model="preset.label" class="reminder-name" type="text" maxlength="20" aria-label="提醒名称" @change="persistReminders" />
              <button type="button" class="icon-button danger" :title="`删除${preset.label}`" :aria-label="`删除${preset.label}`" @click="removePresetReminder(preset.id)"><Trash2 :size="16" /></button>
            </div>
            <input v-model="preset.text" class="reminder-text" type="text" maxlength="40" :aria-label="`${preset.label}提醒内容`" @change="persistReminders" />
            <label class="interval">每 <input v-model.number="preset.intervalMin" type="number" min="1" max="240" :aria-label="`${preset.label}间隔分钟`" @change="persistReminders" /> 分钟</label>
            <WeekdayPicker v-model="preset.weekdays" :label="`${preset.label} · 重复日期`" @change="persistReminders" />
            <p v-if="!preset.weekdays.length" class="status">未选择重复日期，已暂停</p>
          </article>
          <article v-for="item in reminders.customs" :key="item.id" class="reminder-item" :data-reminder="item.id">
            <div class="reminder-top">
              <input v-model="item.enabled" class="toggle" type="checkbox" aria-label="启用自定义提醒" @change="persistReminders" />
              <input v-model="item.text" class="reminder-name" type="text" maxlength="40" aria-label="自定义提醒内容" @change="persistReminders" />
              <button type="button" class="icon-button danger" title="删除自定义提醒" aria-label="删除自定义提醒" @click="removeCustomReminder(item.id)"><Trash2 :size="16" /></button>
            </div>
            <label class="interval">每 <input v-model.number="item.intervalMin" type="number" min="1" max="240" aria-label="自定义提醒间隔分钟" @change="persistReminders" /> 分钟</label>
            <WeekdayPicker v-model="item.weekdays" :label="`${item.text} · 重复日期`" @change="persistReminders" />
            <p v-if="!item.weekdays.length" class="status">未选择重复日期，已暂停</p>
          </article>
          <details class="add-reminder">
            <summary><Plus :size="16" /> 添加日常提醒</summary>
            <form @submit.prevent="addCustomReminder">
              <label class="field">提醒内容<input v-model="customDraft" type="text" maxlength="40" required placeholder="例如：该吃药啦" /></label>
              <label class="interval">每 <input v-model.number="customInterval" type="number" min="1" max="240" aria-label="新增提醒间隔分钟" /> 分钟</label>
              <WeekdayPicker v-model="customWeekdays" label="新提醒 · 重复日期" />
              <button type="submit" class="button primary" :disabled="!customDraft.trim() || !customWeekdays.length"><Plus :size="16" /> 添加提醒</button>
            </form>
          </details>
        </section>
        <section class="section">
          <div class="section-heading"><h2>指定时间</h2><span class="count">{{ reminders.scheduled.length }} 条</span></div>
          <article v-for="item in reminders.scheduled" :key="item.id" class="reminder-item" :data-reminder="item.id">
            <div class="reminder-top">
              <input v-model="item.enabled" class="toggle" type="checkbox" aria-label="启用指定时间提醒" :disabled="item.repeat === 'once' && Date.parse(item.at) <= Date.now()" @change="persistReminders" />
              <input v-model="item.text" class="reminder-name" type="text" maxlength="40" aria-label="指定时间提醒内容" @change="persistReminders" />
              <button type="button" class="icon-button danger" title="删除指定时间提醒" aria-label="删除指定时间提醒" @click="removeScheduledReminder(item.id)"><Trash2 :size="16" /></button>
            </div>
            <div class="schedule-fields">
              <label class="field">开始日期与时间<input type="datetime-local" :value="localDateTime(item.at)" @change="onScheduledTimeChange(item, $event)" /></label>
              <label class="field">重复<select v-model="item.repeat" @change="persistReminders"><option value="once">仅一次</option><option value="weekly">每周重复</option></select></label>
            </div>
            <WeekdayPicker v-if="item.repeat === 'weekly'" v-model="item.weekdays" :label="`${item.text} · 重复日期`" @change="persistReminders" />
            <p class="status">{{ scheduledSummary(item) }}</p>
          </article>
          <details class="add-reminder">
            <summary><Plus :size="16" /> 添加指定时间提醒</summary>
            <form @submit.prevent="addScheduledReminder">
              <label class="field">提醒内容<input v-model="scheduledDraft" type="text" maxlength="40" required placeholder="例如：出门赴约" /></label>
              <div class="schedule-fields">
                <label class="field">开始日期与时间<input v-model="scheduledAt" type="datetime-local" required /></label>
                <label class="field">重复<select v-model="scheduledRepeat"><option value="once">仅一次</option><option value="weekly">每周重复</option></select></label>
              </div>
              <WeekdayPicker v-if="scheduledRepeat === 'weekly'" v-model="scheduledWeekdays" label="新提醒 · 重复日期" />
              <p v-if="scheduledError" class="status error" role="alert">{{ scheduledError }}</p>
              <button type="submit" class="button primary" :disabled="!scheduledDraft.trim() || !scheduledAt || (scheduledRepeat === 'weekly' && !scheduledWeekdays.length)"><Plus :size="16" /> 添加提醒</button>
            </form>
          </details>
        </section>
        <section class="section">
          <div class="section-heading"><h2>节日祝福</h2><span class="tag" :class="{ mint: holidayGreeting.enabled }">{{ holidayGreeting.enabled ? '已开启' : '已关闭' }}</span></div>
          <label class="setting-row"><span>节假日自动祝福</span><input v-model="holidayGreeting.enabled" class="toggle" type="checkbox" @change="persistHolidayGreeting" /></label>
          <label class="field">当天触发时间<input v-model="holidayGreeting.time" type="time" required @change="persistHolidayGreeting" /></label>
          <p class="status">内置元旦、情人节、520、儿童节、国庆、平安夜、圣诞及春节、元宵、端午、七夕、中秋、重阳、腊八、除夕等农历节日；当天到点自动祝福一次，遵守安静时段与提醒方式。</p>
          <details class="add-reminder">
            <summary><Plus :size="16" /> 自定义节日（{{ holidayGreeting.customFestivals.length }} 个）</summary>
            <article v-for="item in holidayGreeting.customFestivals" :key="item.id" class="reminder-item">
              <div class="reminder-top">
                <input v-model="item.name" class="reminder-name" type="text" maxlength="20" placeholder="节日 / 纪念日名称" aria-label="自定义节日名称" @change="persistHolidayGreeting" />
                <input v-model="item.date" class="holiday-date" type="text" maxlength="5" placeholder="MM-DD" aria-label="公历日期（月-日）" @change="persistHolidayGreeting" />
                <button type="button" class="icon-button danger" title="删除自定义节日" aria-label="删除自定义节日" @click="removeHolidayFestival(item.id)"><Trash2 :size="16" /></button>
              </div>
              <textarea v-model="item.greeting" class="reminder-text holiday-textarea" rows="2" maxlength="600" placeholder="祝福语，每行一条；留空使用通用祝福" aria-label="自定义节日祝福语" @change="persistHolidayGreeting"></textarea>
            </article>
            <form @submit.prevent="addHolidayFestival">
              <label class="field">节日名称<input v-model="holidayDraft.name" type="text" maxlength="20" required placeholder="例如：我们的纪念日" /></label>
              <label class="field">公历日期<input v-model="holidayDraft.date" type="text" maxlength="5" required placeholder="MM-DD" pattern="(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])" /></label>
              <label class="field">祝福语（可选，每行一条）<textarea v-model="holidayDraft.greeting" rows="2" maxlength="600"></textarea></label>
              <p v-if="holidayError" class="status error" role="alert">{{ holidayError }}</p>
              <button type="submit" class="button primary"><Plus :size="16" /> 添加节日</button>
            </form>
          </details>
          <details class="add-reminder">
            <summary><Plus :size="16" /> 自定义节日祝福语</summary>
            <label v-for="festival in BUILTIN_HOLIDAYS" :key="festival.id" class="field">
              {{ festival.name }}
              <textarea v-model="holidayGreeting.greetings[festival.id]" class="reminder-text holiday-textarea" rows="2" maxlength="600" :placeholder="festival.greetings[0]" :aria-label="`${festival.name}祝福语`" @change="persistHolidayGreeting"></textarea>
            </label>
            <p class="status">每行一条；留空则使用管理端下发或内置祝福语。</p>
          </details>
        </section>
      </div>

      <div v-show="activeTab === 'inbox'" class="page-content">
        <section class="section">
          <div class="section-heading"><h2>我的留言入口</h2><span class="tag mint">{{ inboxCode ? '已就绪' : '未就绪' }}</span></div>
          <label class="field">你的名字<input v-model="ownerName" type="text" maxlength="20" placeholder="希望伙伴怎么称呼你" @change="onOwnerNameChange" /></label>
          <div class="share"><input :value="shareUrl" aria-label="留言链接" placeholder="联网后生成留言链接" readonly /><button type="button" class="icon-button" :disabled="!shareUrl" :title="copied ? '已复制' : '复制链接'" :aria-label="copied ? '已复制' : '复制链接'" @click="copyShareUrl"><Check v-if="copied" :size="18" /><Copy v-else :size="18" /></button></div>
          <p v-if="!inboxCode" class="status" role="status">{{ inboxIssueFailed ? '留言链接获取失败，请联网后重试。' : '留言链接尚未就绪，请联网后重试。' }} <button type="button" class="button" :disabled="inboxRetrying" @click="retryInboxCode"><RefreshCw :size="14" /> 重试连接</button></p>
          <p v-if="copied" class="status" role="status">链接已复制</p>
          <div class="onboarding-actions">
            <button type="button" class="button" :disabled="!inboxCode" @click="openSharePage"><MessageCircle :size="16" /> 打开留言页</button>
            <button type="button" class="button" :disabled="selfTestBusy || contentBusy || !!syncProgress || !characterId || !ownerName.trim() || !inboxCode" @click="sendSelfTest"><Send :size="16" />{{ selfTestBusy ? '等待留言…' : selfTestStage === 'error' ? '重试测试留言' : '给自己发测试留言' }}</button>
          </div>
          <p v-if="selfTestStatus" class="status" :class="{ error: selfTestStage === 'error' }" role="status">{{ selfTestStatus }}</p>
        </section>
        <section class="section">
          <div class="section-heading"><h2>收到的心意 <span class="count">{{ mails.length }}</span></h2><button v-if="mails.length" type="button" class="icon-button danger" title="清空留言记录" aria-label="清空留言记录" @click="onClearMails"><Trash2 :size="17" /></button></div>
          <InboxImageSettings v-if="inboxCode" />
          <div v-if="!mails.length" class="empty-state"><MessageCircle :size="32" /><p>还没有留言，等一份小小的心意</p></div>
          <InboxMailList v-else-if="activeTab === 'inbox'" :mails="mails" @changed="refreshMails" />
        </section>
      </div>

      <div v-show="activeTab === 'activity'" class="page-content">
        <section class="section" aria-label="今日陪伴">
          <div class="section-heading"><h2>今日陪伴</h2><span class="tag mint">本机统计</span></div>
          <dl class="cache-usage activity-usage">
            <div><dt>今日陪伴</dt><dd>{{ activityCompanion }}</dd></div>
            <div><dt>今日活跃</dt><dd>{{ activityActive }}</dd></div>
            <div><dt>今日摸鱼</dt><dd>{{ activityIdle }}</dd></div>
            <div><dt>按键 / 点击</dt><dd>{{ activityStats?.keyboardEnabled ? `${activityStats.keyPresses.toLocaleString()} / ${activityStats.mouseClicks.toLocaleString()}` : "需开启输入统计" }}</dd></div>
          </dl>
          <p class="status">活跃 / 摸鱼需开启输入统计：2 分钟内有按键或点击算活跃，超时无输入算摸鱼。</p>
        </section>
        <section class="section" aria-label="连续与累计">
          <div class="section-heading"><h2>连续与累计</h2></div>
          <dl class="cache-usage activity-usage">
            <div><dt>连续陪伴</dt><dd>{{ activityStats ? `${activityStats.streakDays} 天` : "—" }}</dd></div>
            <div><dt>累计陪伴</dt><dd>{{ activityTotal }}</dd></div>
          </dl>
          <p class="status">当天陪伴满 1 分钟计入使用天数；历史明细最多保留 400 天，长期累计单独保存在本机。</p>
        </section>
        <section class="section" aria-label="输入统计">
          <div class="section-heading"><h2>输入统计</h2><span class="tag" :class="{ mint: activityStats?.keyboardStatus === 'listening' }">{{ activityInputStatus }}</span></div>
          <label class="setting-row"><span>统计按键与鼠标点击</span><input class="toggle" type="checkbox" :checked="activityStats?.keyboardEnabled ?? false" :disabled="activitySaving || !activityStats" @change="toggleActivityInput" /></label>
          <p class="status" :class="{ error: !!activityError && activityError !== '统计读取失败' }" role="status">{{ activityStats?.keyboardStatus === 'permission_required' ? '请在 macOS 系统设置的隐私与安全性中允许输入监控，授权后重启应用。' : '默认关闭；只记次数，不记录内容、坐标或窗口。' }}</p>
          <p v-if="activityError" class="status error" role="status">{{ activityError }}</p>
        </section>
        <section class="section" aria-label="软件使用">
          <div class="section-heading">
            <h2>软件使用</h2>
            <span class="tag" :class="{ mint: activityStats?.appUsageEnabled }">{{ activityStats?.appUsageEnabled ? '统计中' : '未开启' }}</span>
          </div>
          <label class="setting-row"><span>统计前台软件停留</span><input class="toggle" type="checkbox" :checked="activityStats?.appUsageEnabled ?? false" :disabled="appUsageSaving || !activityStats" @change="toggleAppUsage" /></label>
          <p class="status">独立开关，默认关闭；界面只显示图标和停留时长，悬停可看名称。</p>
          <div class="cache-actions">
            <button type="button" class="button" :disabled="appUsageSaving || !activityStats?.apps?.length" @click="clearAppUsage"><Trash2 :size="16" />清空今日软件统计</button>
          </div>
          <div v-if="!activityStats?.appUsageEnabled" class="empty-state"><Clock :size="32" /><p>开启后开始记录今日前台软件</p></div>
          <div v-else-if="!rankedApps.length" class="empty-state"><Clock :size="32" /><p>暂无软件停留记录</p></div>
          <ul v-else class="app-icon-grid" aria-label="今日软件停留">
            <li v-for="item in rankedApps" :key="item.path || item.name" :title="`${item.name} · ${formatActivityDuration(item.ms)}`">
              <img v-if="item.path && appIcons[item.path]" :src="appIcons[item.path]" alt="" />
              <span v-else class="app-icon-fallback" aria-hidden="true"></span>
              <em>{{ formatCompactDuration(item.ms) }}</em>
            </li>
          </ul>
        </section>
        <section class="section" aria-label="分享图">
          <div class="section-heading"><h2>分享图</h2><span class="tag">仅本机</span></div>
          <div class="cache-actions">
            <button type="button" class="button primary" :disabled="!activityStats || shareBusy" @click="buildShareImage"><Heart :size="16" />{{ shareBusy ? "生成中…" : "生成分享图" }}</button>
            <button type="button" class="button" :disabled="!sharePreview || shareBusy" @click="buildShareImage"><RefreshCw :size="16" />换一个样式</button>
            <button type="button" class="button" :disabled="!sharePreview || shareBusy" @click="downloadShareImage"><Download :size="16" />保存图片</button>
          </div>
          <p v-if="shareStatus" class="status" role="status">{{ shareStatus }}</p>
          <figure v-if="sharePreview" class="share-preview"><img :src="sharePreview" alt="今日陪伴分享图预览" /></figure>
        </section>
      </div>

      <div v-show="activeTab === 'settings'" class="page-content">
        <section class="section">
          <div class="section-heading"><h2>我的身份</h2><span v-if="desktopUser?.code" class="tag" :class="{ mint: desktopUser.enabled }">{{ desktopUser.enabled ? '已识别' : '受限资源已停用' }}</span></div>
          <div class="setting-row"><span>用户码</span><div class="user-code"><code>{{ desktopUser?.code || '首次联网后自动分配' }}</code><button type="button" class="icon-button" title="复制用户码" aria-label="复制用户码" :disabled="!desktopUser?.code" @click="copyUserCode"><Check v-if="userCodeCopied" :size="16" /><Copy v-else :size="16" /></button></div></div>
          <form @submit.prevent="updateNickname"><label class="field">用户昵称<input v-model="nicknameDraft" maxlength="20" required :disabled="nicknameBusy" /></label><button type="submit" class="button" :disabled="nicknameBusy || !nicknameDraft.trim()"><Check :size="16" />{{ nicknameBusy ? '保存中…' : '保存昵称' }}</button></form>
          <p v-if="nicknameStatus" class="status" role="status">{{ nicknameStatus }}</p>
        </section>
        <section class="section">
          <div class="section-heading"><h2>启动设置</h2></div>
          <label class="setting-row"><span>开机自启</span><input v-model="autoStart" class="toggle" type="checkbox" @change="onAutoStartChange" /></label>
        </section>
        <section class="section" aria-label="隐私设置">
          <div class="section-heading"><h2>隐私设置</h2></div>
          <label class="setting-row"><span>上报累计使用信息</span><input class="toggle" type="checkbox" :checked="reportUsage" :disabled="reportingBusy" @change="onReportingChange" /></label>
          <p class="status">默认关闭。开启后向服务器上报累计陪伴时长与使用天数，不包含按键、鼠标或软件明细。关闭后保留服务器已有汇总；在线状态、版本和系统信息仍会更新。</p>
          <p v-if="reportingStatus" class="status error" role="status">{{ reportingStatus }}</p>
        </section>
        <section class="section" aria-label="角色资源缓存">
          <div class="section-heading"><h2>角色资源缓存</h2><span class="tag">{{ cacheUsage ? updateBytes(cacheUsage.totalBytes) : '读取不可用' }}</span></div>
          <dl class="cache-usage"><div><dt>当前伙伴</dt><dd>{{ cacheUsage ? updateBytes(cacheUsage.currentBytes) : '—' }}</dd></div><div><dt>可清理资源</dt><dd>{{ cacheUsage ? updateBytes(cacheUsage.unusedBytes) : '—' }}</dd></div></dl>
          <div class="cache-actions">
            <button type="button" class="button" :disabled="cacheBusy || contentBusy || !!syncProgress || !cacheUsage?.unusedBytes" @click="manageCache('clear')"><Trash2 :size="16" />清理闲置资源</button>
            <button type="button" class="button" :disabled="cacheBusy || contentBusy || !!syncProgress || !characterId" @click="manageCache('download')"><RefreshCw :size="16" :class="{ spinning: cacheBusy && !!syncProgress }" />重新下载当前伙伴</button>
          </div>
          <p v-if="cacheStatus" class="status" :class="{ error: cacheError }" role="status">{{ cacheStatus }}</p>
        </section>
        <section class="section">
          <div class="section-heading"><h2>版本更新</h2><span class="tag mint">v{{ appVersion || "—" }}</span></div>
          <p v-if="IS_TEST_BUILD" class="status">本地测试版 · 使用独立测试安装包更新</p>
          <div v-if="!IS_TEST_BUILD" class="segmented" role="group" aria-label="更新安装方式">
            <label :class="{ selected: updateMode === 'confirm' }"><input v-model="updateMode" type="radio" name="updateMode" value="confirm" @change="onUpdateModeChange" />确认后安装</label>
            <label :class="{ selected: updateMode === 'auto' }"><input v-model="updateMode" type="radio" name="updateMode" value="auto" @change="onUpdateModeChange" />自动安装</label>
          </div>
          <button v-if="!IS_TEST_BUILD" type="button" class="button" :disabled="updateBusy" @click="onCheckUpdate"><RefreshCw :size="16" :class="{ spinning: updateBusy }" />{{ updateBusy ? "更新进行中…" : updateProgress.stage === 'error' ? "重试更新" : "检查更新" }}</button>
          <div v-if="updateProgress.stage === 'downloading'" class="content-progress update-download" role="status">
            <div><span>{{ updateStatus }}</span><strong>{{ updatePercent === undefined ? '下载中' : `${updatePercent}%` }}</strong></div>
            <progress :value="updatePercent" max="100" aria-label="软件更新下载进度" />
            <p>{{ updateBytes(updateProgress.downloaded) }}{{ updateProgress.total ? ` / ${updateBytes(updateProgress.total)}` : ' · 总大小未知' }}</p>
          </div>
          <p v-else-if="updateStatus" class="status" :class="{ error: updateProgress.stage === 'error' }" role="status">{{ updateStatus }}</p>
        </section>
        <section class="section">
          <div class="section-heading"><h2>意见反馈</h2></div>
          <form @submit.prevent="sendFeedback"><label class="field">想告诉我们的事<textarea v-model="feedbackText" maxlength="1000" required placeholder="遇到的问题或建议" /></label><button type="submit" class="button primary" :disabled="feedbackBusy || !feedbackText.trim()"><Send :size="16" />{{ feedbackBusy ? "发送中…" : "发送反馈" }}</button><p v-if="feedbackStatus" class="status" :class="{ error: feedbackError }" role="status">{{ feedbackStatus }}</p></form>
        </section>
        <section class="section">
          <div class="section-heading"><h2>请喝杯奶茶</h2><Heart :size="17" class="support-heart" /></div>
          <div class="donate-grid"><figure><img :src="donateWechatUrl" alt="微信收款码" /><figcaption>微信支付</figcaption></figure><figure><img :src="donateAlipayUrl" alt="支付宝收款码" /><figcaption>支付宝</figcaption></figure></div>
        </section>
      </div>
      <div v-show="activeTab === 'about'" class="page-content">
        <section class="section">
          <div class="section-heading"><h2>联系开发者</h2><button type="button" class="icon-button" title="刷新联系信息" aria-label="刷新联系信息" @click="refreshDeveloper"><RefreshCw :size="16" /></button></div>
          <p v-if="developerStatus" class="status" role="status">{{ developerStatus }}</p>
          <template v-if="developer">
            <p class="developer-name">{{ developer.name }}</p>
            <div v-if="developer.email" class="developer-email"><span>{{ developer.email }}</span><button type="button" class="icon-button" :title="developerEmailCopied ? '已复制' : '复制邮箱'" :aria-label="developerEmailCopied ? '已复制' : '复制邮箱'" @click="copyDeveloperEmail"><Check v-if="developerEmailCopied" :size="16" /><Copy v-else :size="16" /></button></div>
            <div class="contact-codes">
              <figure v-if="developer.wechatQr"><img :src="developer.wechatQr" alt="微信联系二维码" /><figcaption>微信联系</figcaption></figure>
              <figure v-if="developer.qqQr"><img :src="developer.qqQr" alt="QQ 联系二维码" /><figcaption>QQ 联系</figcaption></figure>
            </div>
          </template>
        </section>
        <section class="section">
          <div class="section-heading"><h2>素材与权益</h2></div>
          <p class="rights-notice">角色素材权利归原作者所有。如您认为相关内容侵犯了您的权益，请联系开发者并提供相关说明，我们会及时核实，删除或调整相关内容。</p>
        </section>
      </div>
    </div>
    <dialog ref="applicationDialog" class="access-dialog" @cancel="accessBusy && $event.preventDefault()" @close="applyingCharacter = null">
      <form @submit.prevent="submitApplication">
        <div class="section-heading"><h2>{{ applyingCharacter?.name }}</h2><button type="button" class="icon-button" title="关闭申请" aria-label="关闭申请" :disabled="accessBusy" @click="applicationDialog?.close()"><X :size="18" /></button></div>
        <label class="field">申请说明（选填）<textarea v-model="applicationReason" maxlength="500" rows="4" :disabled="accessBusy"></textarea></label>
        <p v-if="applicationStatus" class="status error" role="alert">{{ applicationStatus }}</p>
        <div class="commands"><button type="button" class="button" :disabled="accessBusy" @click="applicationDialog?.close()">取消</button><button type="submit" class="button primary" :disabled="accessBusy"><Send :size="16" />{{ accessBusy ? '提交中…' : '提交申请' }}</button></div>
      </form>
    </dialog>
  </main>
</template>

<style scoped>
.panel {
  --ink: #3e3a44;
  --muted: #85818b;
  --accent: #b94c6d;
  --line: #eeebee;
  display: grid;
  grid-template-columns: 164px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  color: var(--ink);
  background: #fff;
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  font-size: 13px;
  letter-spacing: 0;
}
button, input, textarea, select { font: inherit; color: inherit; }
button, label, summary { -webkit-tap-highlight-color: transparent; }
button { cursor: pointer; }
button:disabled { cursor: default; opacity: .5; }
button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, summary:focus-visible { outline: 2px solid #b94c6d; outline-offset: 3px; }
.sidebar { display: flex; flex-direction: column; min-height: 0; padding: 26px 14px 18px; background: #fff5f7; border-right: 1px solid #f2e7eb; overflow-y: auto; }
.brand { display: flex; align-items: center; gap: 7px; color: inherit; text-decoration: none; margin-bottom: 34px; }
.brand img { width: 35px; height: 44px; object-fit: contain; }
.brand span { display: grid; gap: 6px; }
.brand strong { font-size: 16px; font-weight: 800; }
.brand small { font-size: 10px; color: #a47e8c; }
nav { display: grid; gap: 7px; }
nav button { display: flex; align-items: center; gap: 10px; min-height: 43px; padding: 10px 12px; border: 0; border-radius: 7px; background: transparent; color: #8b7681; text-align: left; }
nav button:hover { background: #faeaf0; }
nav button.selected { background: #f6dfe8; color: #a44465; font-weight: 700; }
nav em { margin-left: auto; font-size: 10px; font-style: normal; }
.sidebar-bottom { margin-top: auto; padding: 30px 8px 0; color: #aa949e; font-size: 10px; line-height: 1.7; }
.sidebar-bottom p { margin: 10px 0 3px; }
.update-summary { padding: 0; margin: 0 0 12px; border: 0; background: transparent; color: var(--accent); font-size: 11px; text-align: left; overflow-wrap: anywhere; }
.online { display: flex; gap: 6px; align-items: center; color: #7b8e85; font-size: 11px; }
.online i { width: 6px; height: 6px; border-radius: 50%; background: #6ba58b; }
.workspace { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.panel.setup-panel { grid-template-columns: minmax(0, 1fr); }
.setup-panel .workspace { width: 100%; max-width: 760px; margin: 0 auto; }
.setup-panel .onboarding { padding-bottom: 20px; }
.page-header { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; min-height: 99px; padding: 20px 30px 18px; border-bottom: 1px solid var(--line); }
.page-header p { font-size: 10px; color: #a09aa4; margin: 0 0 7px; }
.resource-notice { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; margin: 12px 16px 0; padding: 8px 10px; border: 1px solid #edc4d4; border-radius: 6px; background: #fff5f7; color: #a44465; }
.resource-notice > svg { flex: 0 0 16px; }
.resource-notice-link { flex: 1; min-width: 0; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
h1 { margin: 0; font-size: 21px; font-weight: 700; line-height: 1.4; }
.page-content { padding: 0 30px 22px; overflow-y: auto; min-height: 0; scrollbar-width: thin; scrollbar-color: #e9dbe1 transparent; }
.section { padding: 22px 0; border-bottom: 1px solid var(--line); }
.section:last-child { border-bottom: 0; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; }
h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; font-weight: 700; }
.tag { display: inline-block; padding: 3px 7px; border-radius: 4px; background: #fff0f4; color: #ad5a75; font-size: 10px; font-weight: 500; }
.tag.mint { background: #edf7f1; color: #59856b; }
.count { color: #a29ba6; font-size: 11px; font-weight: 400; }
.character-options { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 148px), 1fr)); gap: 14px; }
.character-filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 18px; }
.character-filters > input { flex: 1 1 140px; min-width: 0; width: 100%; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
.scope-tabs { display: flex; gap: 2px; padding: 3px; border-radius: 6px; background: #f4f2f5; }
.scope-tabs button { min-height: 32px; padding: 6px 10px; border: 0; border-radius: 4px; background: transparent; color: var(--muted); font-size: 12px; }
.scope-tabs button[aria-pressed="true"] { background: #fff; color: var(--accent); box-shadow: 0 1px 3px #36233314; }
.character-select { display: block; width: 100%; min-width: 0; border: 0; padding: 0; background: transparent; text-align: left; }
.character-download { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px; padding: 6px 8px; border-top: 1px solid var(--line); background: #fff; }
.character-download > span { color: var(--muted); font-size: 10px; }
.character-tools { display: flex; gap: 4px; margin-left: auto; }
.character-tools .icon-button { width: 28px; height: 28px; }
.character-pagination { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.character-pagination > span { margin-right: auto; color: var(--muted); font-size: 12px; }
.current-partner > img { display: block; width: 100%; height: 150px; object-fit: contain; }
.character-option { position: relative; display: grid; border: 1px solid #e9e7ed; border-radius: 8px; overflow: hidden; cursor: pointer; background: #f6f8fb; }
.character-option.female { background: #fff5f7; }
.character-option.selected { border-color: #cc7893; box-shadow: 0 0 0 1px #cc7893; }
.character-option:focus-within { outline: 2px solid var(--accent); outline-offset: 3px; }
.character-option > input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.portrait { height: 100px; padding: 8px 0 0; display: flex; align-items: flex-end; justify-content: center; }
.portrait img { display: block; width: 100%; height: 100%; object-fit: contain; object-position: center bottom; }
.preview-unavailable { align-self: center; color: var(--muted); font-size: 11px; padding: 8px; text-align: center; }
.character-caption { display: flex; align-items: center; justify-content: space-between; gap: 4px; min-height: 32px; padding: 6px 8px; font-size: 12px; font-weight: 600; overflow-wrap: anywhere; background: rgba(255,255,255,.75); }
.character-caption span { min-width: 0; }
.character-caption svg { flex-shrink: 0; }
.character-caption svg { color: var(--accent); }
.onboarding-steps { display: flex; flex-wrap: wrap; gap: 12px 20px; margin: 0; padding: 0; list-style: none; font-size: 12px; color: var(--muted); }
.onboarding-steps li { display: inline-flex; gap: 6px; align-items: center; }
.onboarding-steps li.done { color: #59856b; }
.onboarding-steps li > span { display: inline-grid; place-items: center; width: 16px; height: 16px; border: 1px solid var(--line); border-radius: 50%; font-size: 10px; }
.onboarding-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
.onboarding-actions a { text-decoration: none; }
.action-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 128px), 1fr)); gap: 10px; }
.action-button { display: flex; align-items: center; justify-content: center; gap: 9px; min-width: 0; min-height: 46px; padding: 10px 9px; border: 1px solid #e9e5e9; border-radius: 7px; background: #fff; }
.action-button:hover { background: #fff5f8; border-color: #dda0b5; }
.action-button svg { flex-shrink: 0; color: #b66b83; }
.action-button span { min-width: 0; overflow-wrap: anywhere; line-height: 1.6; }
.slider-row { display: grid; grid-template-columns: 70px minmax(0, 1fr) 47px; align-items: center; gap: 14px; min-height: 42px; }
.slider-row input { width: 100%; accent-color: #c57591; }
.slider-row output { color: #8f7e8c; font-size: 11px; text-align: right; font-variant-numeric: tabular-nums; }
.setting-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 44px; }
.user-code { display: flex; align-items: center; gap: 10px; min-width: 0; }
.user-code code { min-width: 0; overflow-wrap: anywhere; }
.cache-usage { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 0; }
.cache-usage dt { color: var(--muted); font-size: 11px; }
.cache-usage dd { margin: 6px 0 0; font-weight: 600; overflow-wrap: anywhere; }
.activity-usage dd { font-variant-numeric: tabular-nums; }
.app-icon-grid {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
  gap: 8px;
}
.app-icon-grid li {
  display: grid;
  justify-items: center;
  gap: 4px;
  padding: 6px 4px;
  border: 1px solid #f3dbe4;
  border-radius: 12px;
  background: #fffafc;
}
.app-icon-grid img,
.app-icon-fallback {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  object-fit: contain;
}
.app-icon-fallback { background: linear-gradient(160deg, #ffe8ef, #f0d4de); }
.app-icon-grid em {
  font-style: normal;
  color: #8f7e8c;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: center;
  line-height: 1.2;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.share-preview { margin: 12px 0 0; }
.share-preview img { width: min(100%, 360px); border: 1px solid var(--line, #f0d4de); border-radius: 12px; background: #fff; }
.cache-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
.cache-actions > .button { margin-top: 0; }
.toggle { appearance: none; width: 32px; height: 19px; flex: 0 0 32px; margin: 0; border-radius: 12px; border: 1px solid #d8d5dd; background: #e8e5eb; cursor: pointer; transition: background .15s; }
.toggle::before { content: ""; display: block; width: 13px; height: 13px; margin: 2px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px #0001; transition: transform .15s; }
.toggle:checked { background: #bd718d; border-color: #bd718d; }
.toggle:checked::before { transform: translateX(13px); }
.toggle:disabled { opacity: .45; cursor: default; }
.icon-button { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 32px; width: 32px; height: 32px; padding: 0; border: 1px solid #e9e5eb; border-radius: 6px; background: #fff; color: #8a7a88; }
.icon-button:hover { color: var(--accent); background: #fff3f7; }
.icon-button.danger { border-color: transparent; }
.notification-options { display: grid; grid-template-columns: 1fr 1fr; gap: 25px; }
.reminder-item { padding: 16px; margin-top: 12px; border: 1px solid #ebe6eb; border-radius: 8px; background: #fff; }
.reminder-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
.reminder-name { flex: 1; width: 0; min-width: 0; border: 0; border-bottom: 1px solid transparent; background: transparent; padding: 7px 0; font-weight: 600; }
.reminder-name:hover, .reminder-name:focus { border-bottom-color: #e3d5de; }
.reminder-text { width: 100%; margin: 8px 0 10px; padding: 9px 10px; border: 1px solid #eee9ee; border-radius: 5px; background: #fcfafc; font-size: 12px; }
.holiday-date { flex: none; width: 74px; padding: 7px 6px; border: 1px solid #eee9ee; border-radius: 5px; background: #fcfafc; font-size: 12px; }
.holiday-textarea { resize: vertical; line-height: 1.6; }
.interval { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; color: #8a808e; font-size: 12px; }
.interval input { width: 65px; padding: 6px 8px; border: 1px solid #e6dfe7; border-radius: 5px; background: #fff; }
.add-reminder { margin-top: 16px; }
.add-reminder summary { display: flex; align-items: center; gap: 6px; width: fit-content; color: var(--accent); cursor: pointer; font-size: 12px; list-style: none; }
.add-reminder summary::-webkit-details-marker { display: none; }
.add-reminder[open] summary { margin-bottom: 14px; }
.add-reminder form { border-left: 2px solid #f0d9e2; padding-left: 16px; }
.field { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; font-size: 12px; color: #8a808e; min-width: 0; }
.field input, .field textarea, .field select, .share input { display: block; width: 100%; min-width: 0; padding: 10px 11px; border: 1px solid #e6dfe7; border-radius: 6px; background: #fff; color: var(--ink); }
.field textarea { min-height: 92px; resize: vertical; line-height: 1.7; }
.schedule-fields { display: grid; grid-template-columns: minmax(0, 1fr) 118px; align-items: end; gap: 12px; }
.quiet-clock { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.notice-history { max-height: 240px; overflow-y: auto; }
.schedule-fields input { font-size: 11px; }
.button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 36px; padding: 8px 14px; margin-top: 15px; border: 1px solid #e3dce5; border-radius: 6px; background: #fff; font-size: 12px; }
.button:hover { border-color: #ca8ba3; }
.button.primary { border-color: #bb6887; background: #bb6887; color: #fff; }
.button.primary:hover { background: #a95675; }
.status { margin: 10px 0 0; color: #91818c; line-height: 1.6; font-size: 11px; overflow-wrap: anywhere; }
.status.character-status { margin: 0 0 14px; }
.content-progress { display: grid; gap: 8px; margin: 0 0 16px; padding: 12px; border: 1px solid #e9e7ed; border-radius: 6px; background: #f9fafc; font-size: 12px; }
.content-progress > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.content-progress progress { display: block; width: 100%; height: 6px; border: 0; border-radius: 3px; overflow: hidden; accent-color: var(--accent); }
.content-progress progress::-webkit-progress-bar { background: #e9e7ed; }
.content-progress progress::-webkit-progress-value { background: var(--accent); }
.content-progress p { margin: 0; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
.content-progress.update-download { margin: 14px 0 0; }
.status.error { color: #b34a62; }
.access-list { margin-top: 16px; border-top: 1px solid var(--line); }
.access-row { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.access-lock { color: var(--accent); }
.access-copy { display: grid; gap: 4px; min-width: 0; font-size: 12px; overflow-wrap: anywhere; }
.access-copy .status { margin: 0; }
.review-copy { white-space: pre-wrap; }
.application-results { padding: 0 24px 12px; max-height: 240px; overflow-y: auto; }
.application-result { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 12px; }
.application-result > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.application-result p { margin: 6px 0 0; white-space: pre-wrap; color: var(--muted); }
.application-result .button { margin: 0; flex-shrink: 0; padding-inline: 8px; }
.access-row .button { margin: 0; padding-inline: 10px; }
.invitation-form { display: flex; align-items: end; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
.invitation-form .field { flex: 1; min-width: min(100%, 170px); margin: 0; }
.invitation-form .button { margin: 0; }
.access-dialog { width: min(440px, calc(100% - 32px)); max-height: calc(100dvh - 32px); overflow-y: auto; padding: 22px; border: 1px solid #eddee7; border-radius: 8px; background: #fff; color: var(--ink); }
.access-dialog::backdrop { background: #3e354655; }
.access-dialog .section-heading { align-items: center; }
.access-dialog h2 { overflow-wrap: anywhere; min-width: 0; font-size: 16px; }
.access-dialog .commands { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.segmented { display: grid; grid-template-columns: 1fr 1fr; background: #f6f3f7; padding: 4px; border-radius: 7px; gap: 4px; }
.segmented label { position: relative; display: grid; place-items: center; min-height: 34px; border-radius: 5px; color: #8e808f; font-size: 12px; cursor: pointer; }
.segmented label.selected { background: #fff; color: var(--accent); box-shadow: 0 1px 3px #0000000a; }
.segmented input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.segmented label:focus-within { outline: 2px solid var(--accent); }
.share { display: flex; gap: 8px; margin-top: 12px; align-items: center; }
.share input { font-size: 11px; color: #93818e; }
.empty-state { display: flex; flex-direction: column; align-items: center; padding: 32px 10px; color: #bda5b2; text-align: center; }
.empty-state p { font-size: 12px; }
.mail-list { list-style: none; padding: 0; margin: 0; }
.mail-list li { border-bottom: 1px solid var(--line); padding: 15px 0; }
.mail-list li.unread { border-left: 2px solid #c988a1; padding-left: 12px; }
.mail-meta { display: flex; align-items: center; justify-content: space-between; color: #9f91a0; font-size: 11px; }
.mail-list p { margin: 9px 0 0; line-height: 1.8; overflow-wrap: anywhere; }
.support-heart { color: #cb829c; }
.donate-grid { display: flex; justify-content: center; gap: 32px; }
.donate-grid figure { margin: 0; text-align: center; }
.donate-grid img { display: block; width: 120px; height: 120px; object-fit: cover; border: 1px solid #eee8ed; border-radius: 6px; }
.donate-grid figcaption { margin-top: 9px; color: #8f818c; font-size: 11px; }
.developer-name { font-weight: 600; margin: 0 0 12px; overflow-wrap: anywhere; }
.developer-email { display: flex; align-items: center; gap: 10px; color: var(--muted); overflow-wrap: anywhere; }
.developer-email > span { min-width: 0; }
.contact-codes { display: flex; flex-wrap: wrap; gap: 24px; margin-top: 20px; }
.contact-codes figure { margin: 0; text-align: center; }
.contact-codes img { display: block; width: 144px; height: 144px; object-fit: contain; border: 1px solid var(--line); padding: 6px; }
.contact-codes figcaption { margin-top: 8px; color: var(--muted); font-size: 12px; }
.rights-notice { margin: 0; color: var(--muted); line-height: 1.9; }
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 660px) {
  .panel { grid-template-columns: 132px minmax(0, 1fr); }
  .sidebar { padding: 22px 10px 15px; }
  .brand { gap: 4px; }
  .brand img { width: 26px; }
  .brand strong { font-size: 13px; }
  .brand small { font-size: 9px; }
  nav button { padding: 10px 8px; gap: 7px; font-size: 12px; }
  .page-header { padding-left: 20px; padding-right: 20px; }
  .page-content { padding-left: 20px; padding-right: 20px; }
}
@media (max-width: 480px) {
  .panel { grid-template-columns: 58px minmax(0, 1fr); }
  .sidebar { padding: 20px 6px; }
  .brand { justify-content: center; margin-bottom: 24px; }
  .brand img { width: 35px; }
  .brand > span, nav button > span, .sidebar-bottom { display: none; }
  nav button { justify-content: center; padding: 11px 0; position: relative; }
  nav button em { position: absolute; right: 3px; top: 2px; }
  .page-header { min-height: 83px; padding: 16px; }
  .page-content { padding: 0 16px 16px; }
  .character-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .schedule-fields { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .reminder-item { padding: 12px; }
  .notification-options { gap: 15px; }
  .slider-row { grid-template-columns: 60px minmax(0,1fr) 42px; gap: 8px; }
  .donate-grid { gap: 15px; }
  .donate-grid img { width: 100px; height: 100px; }
}
@media (prefers-reduced-motion: reduce) { *, *::before { transition: none !important; animation: none !important; } }
</style>
