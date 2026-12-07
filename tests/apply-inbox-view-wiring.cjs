// Apply only the AC-03 view wiring when a local command environment is available.
// Preview by default; --apply writes only after all expected anchors have matched.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../apps/desktop/src');
const edits = {
  'views/PetWindow.vue': [
    ['import { startDesktopPresence } from "../desktop/user";', 'import { connectDesktopUser, startDesktopPresence } from "../desktop/user";\nimport { EVENT_INBOX_LIST, EVENT_INBOX_RETRY, useInboxCredential, useOwnedInbox, useOwnedInboxStream } from "../desktop/owned-inbox";'],
    ['  markAllRead,\n', ''],
    ['let closeContent: (() => void) | undefined;', `let closeContent: (() => void) | undefined;
const credential = useInboxCredential();
const inboxReady = ref(false);
const ownedCredential = computed(() => inboxReady.value ? credential.value : undefined);
const { code: ownedCode, retryIssue } = useOwnedInbox(ownedCredential);
const streamCharacter = computed(() => characterId.value || "local");
useOwnedInboxStream(ownedCredential, ownedCode, streamCharacter, {
  onMessage: (text, eventId) => { void onIncomingMail(text, eventId).catch(() => {}); },
  onAction: (actionId) => { if (!isQuietTime(quietHours)) void playAction(actionId); },
  onConnected: () => { void reportInstallation(); },
});`],
    ['async function onIncomingMail(text: string) {\n  const { mail, totalToday } = await addMail(text);', 'async function onIncomingMail(text: string, eventId?: string) {\n  const { mail, totalToday } = await addMail(text, eventId);'],
    ['  await markAllRead();\n  todayMailCount.value = await countTodayMails();\n  await emitInboxMail(todayMailCount.value);\n  await openPanelWindow();', '  await openPanelWindow();\n  await emitTo("panel", EVENT_INBOX_LIST, null);'],
    ['  connectInbox(inboxCode);\n\n  unsubscribers.push(watch(contentRevision', `  connectInbox(inboxCode);
  inboxReady.value = true;
  void connectDesktopUser().catch(() => {});
  unsubscribers.push(await listen(EVENT_INBOX_RETRY, () => {
    void connectDesktopUser().then(retryIssue).catch(() => {});
  }));

  unsubscribers.push(watch(contentRevision`],
    ['onUnmounted(() => {\n  actionRequest++;', 'onUnmounted(() => {\n  inboxReady.value = false;\n  actionRequest++;'],
  ],
  'views/PanelWindow.vue': [
    ['import { ensureInboxCode, loadPetState, savePetState } from "../desktop/storage";', 'import { loadPetState, savePetState } from "../desktop/storage";\nimport InboxMailList from "../components/InboxMailList.vue";'],
    ['import { createInboxCode } from "../desktop/inbox";', 'import { EVENT_INBOX_LIST, EVENT_INBOX_RETRY, useInboxCredential, useOwnedInbox } from "../desktop/owned-inbox";'],
    ['const inboxCode = ref("");', `const credential = useInboxCredential();
const { code: inboxCode, issueFailed, retryIssue } = useOwnedInbox(credential);
let unlistenInboxList: (() => void) | undefined;
async function retryInbox() {
  await emitTo("pet", EVENT_INBOX_RETRY, null).catch(() => {});
  await connectDesktopUser().catch(() => {});
  retryIssue();
}`],
    ['const shareUrl = computed(() => {\n  const base', 'const shareUrl = computed(() => {\n  if (!inboxCode.value) return "";\n  const base'],
    ['  await loadDesktopUser();\n  await restoreApplicationResults();', `  await loadDesktopUser();
  void connectDesktopUser().catch(() => {});
  unlistenInboxList = await listen(EVENT_INBOX_LIST, () => {
    if (onboardingComplete.value) activeTab.value = "inbox";
    void refreshMails();
  });
  await restoreApplicationResults();`],
    ['  inboxCode.value = await ensureInboxCode(createInboxCode);\n  await refreshMails();\n  unlistenMail = await onInboxMail(() => {\n    void refreshMails();\n  });', '  unlistenMail = await onInboxMail(() => {\n    void refreshMails();\n  });\n  await refreshMails();'],
    ['onUnmounted(() => {\n  unlistenResults?.();', 'onUnmounted(() => {\n  unlistenInboxList?.();\n  unlistenResults?.();'],
    ['async function copyShareUrl() {\n  try {', 'async function copyShareUrl() {\n  if (!shareUrl.value) return;\n  try {'],
    ['title="复制链接"', 'title="复制链接"'], // Button uses a dynamic title; guarded in copyShareUrl.
    ['          <p v-if="copied" class="status" role="status">链接已复制</p>', `          <p v-if="!inboxCode" class="status" role="status">{{ issueFailed ? '签发失败，请检查网络和桌面身份' : '等待认证收件码' }} <button type="button" class="button" @click="retryInbox">重试获取收件码</button></p>
          <p v-if="copied && inboxCode" class="status" role="status">链接已复制</p>`],
    [`          <ul v-else class="mail-list">
            <li v-for="item in mails" :key="item.id" :class="{ unread: !item.read }"><div class="mail-meta"><time>{{ formatMailTime(item.at) }}</time><span v-if="!item.read" class="tag">未读</span></div><p>{{ item.text }}</p></li>
          </ul>`, '          <InboxMailList v-else :mails="mails" @changed="refreshMails" />'],
  ],
};
// Disable the copy control until a V2 code is available.
edits['views/PanelWindow.vue'][8] = ['@click="copyShareUrl"><Check', ':disabled="!shareUrl" @click="copyShareUrl"><Check'];
const apply = process.argv.includes('--apply');
const updates = Object.entries(edits).map(([name, replacements]) => {
  const file = path.join(root, name);
  const original = fs.readFileSync(file, 'utf8');
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  let next = original.replace(/\r\n/g, '\n');
  for (const [before, after] of replacements) {
    if (next.indexOf(before) < 0 || next.indexOf(before) !== next.lastIndexOf(before)) throw new Error(`Expected exactly one match in ${name}: ${before.split('\n')[0]}`);
    next = next.replace(before, () => after);
  }
  return { file, original, next: next.replace(/\n/g, newline) };
});
for (const { file, original, next } of updates) {
  if (apply) {
    if (fs.readFileSync(file, 'utf8') !== original) throw new Error(`File changed during preparation: ${file}`);
    fs.writeFileSync(file, next, 'utf8');
  }
  console.log(`${apply ? 'Updated' : 'Checked'} ${path.relative(root, file)}`);
}
