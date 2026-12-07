import { computed, shallowRef, watch, type Ref } from "vue";
import { contentRevision, type CharacterId } from "../character/animations";
import { issueInboxCode, subscribeInbox, type InboxHandlers } from "./inbox";
import { desktopUser } from "./user";

export const EVENT_INBOX_LIST = "twogether://inbox/open-list";
export const EVENT_INBOX_RETRY = "twogether://inbox/retry-code";

/** Derive the active credential from the registered, enabled desktop profile. */
export function useInboxCredential() {
  return computed(() => {
    const user = desktopUser.value;
    return user?.enabled && user.code ? user.token : undefined;
  });
}

/** Share a server-issued code only for the current desktop credential. */
export function useOwnedInbox(credential: Readonly<Ref<string | undefined>>) {
  const code = shallowRef("");
  const issueFailed = shallowRef(false);
  const attempt = shallowRef(0);
  watch([credential, attempt], ([token], _previous, onCleanup) => {
    code.value = "";
    issueFailed.value = false;
    if (!token) return;
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 15_000);
    let current = true;
    onCleanup(() => {
      current = false;
      clearTimeout(timer);
      request.abort();
    });
    void issueInboxCode(token, request.signal).then((issued) => {
      if (current && !request.signal.aborted) code.value = issued;
    }).catch(() => {
      if (current) issueFailed.value = true;
    }).finally(() => clearTimeout(timer));
  }, { immediate: true, flush: "sync" });
  return { code: computed(() => code.value), issueFailed: computed(() => issueFailed.value), retryIssue: () => { attempt.value++; } };
}

/** The pet owns the only V2 stream. The existing legacy stream remains independent. */
export function useOwnedInboxStream(
  credential: Readonly<Ref<string | undefined>>,
  code: Readonly<Ref<string>>,
  character: Readonly<Ref<CharacterId>>,
  handlers: InboxHandlers,
) {
  watch([credential, code, character, contentRevision], ([token, currentCode, characterId], _previous, onCleanup) => {
    if (!token || !currentCode || !characterId) return;
    let current = true;
    const close = subscribeInbox(currentCode, {
      onConnected: () => { if (current) handlers.onConnected?.(); },
      onMessage: (text, eventId, image) => { if (current && eventId) handlers.onMessage(text, eventId, image); },
      onAction: (action) => { if (current) handlers.onAction(action); },
    }, characterId, token);
    onCleanup(() => {
      current = false;
      close();
    });
  }, { immediate: true, flush: "sync" });
}
