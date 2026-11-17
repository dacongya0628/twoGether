import { unzip } from "fflate";
import { shallowRef } from "vue";
import { apiBaseUrl, IS_TEST_BUILD } from "../api/client";
import { connectDesktopUser, desktopHeaders } from "../desktop/user";
import { applyCharacterCatalog, getActions, type AnimationConfig } from "./animations";

interface RemoteAction {
  id: string;
  name: string;
  fps: number;
  loop: boolean;
  sha256: string;
  url: string;
  preview?: string;
  frameCount: number;
}
interface Catalog {
  revision: string;
  characters: { id: string; name: string; restricted?: boolean; defaultActionId?: string; actions: RemoteAction[] }[];
}

export interface ContentProgress {
  characterId: string;
  completed: number;
  total: number;
  percent: number;
  detail: string;
}
export const contentProgress = shallowRef<ContentProgress | null>(null);

const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const activeUrls: string[] = [];
let pending: Promise<void> | undefined;
let pendingCharacterId: string | undefined;
let database: Promise<IDBDatabase> | undefined;
let loadedRevision = "";
let activeCharacter: Catalog["characters"][number] | undefined;

export interface ContentCacheUsage {
  totalBytes: number;
  currentBytes: number;
  unusedBytes: number;
}

/** Serialize downloads, offline restoration and cleanup across both webviews. */
async function withContentLock<T>(operation: () => Promise<T>): Promise<T> {
  return typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks.request("twogether-content", operation) : operation();
}

/** Open persistent resource storage shared by the panel and pet windows. */
function db(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(IS_TEST_BUILD ? "twogether-content-dev" : "twogether-content", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("packs");
      request.result.createObjectStore("settings");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Read one cached archive or the last complete resource catalog. */
async function read<T>(store: string, key: string): Promise<T | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Wait for durable IndexedDB commits before switching the active catalog. */
async function write(store: string, key: string, value: unknown): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Inspect cached binary sizes without loading every archive into memory at once. */
async function inspectCache(characterId: string, removeUnused = false): Promise<ContentCacheUsage> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["packs", "settings"], removeUnused ? "readwrite" : "readonly");
    const usage = { totalBytes: 0, currentBytes: 0, unusedBytes: 0 };
    const catalog = tx.objectStore("settings").get("catalog");
    const request = tx.objectStore("settings").get(`character:${characterId}`);
    request.onsuccess = () => {
      const characters = [(catalog.result as Catalog | undefined)?.characters?.find((item) => item.id === characterId), request.result as Catalog["characters"][number] | undefined, activeCharacter?.id === characterId ? activeCharacter : undefined];
      const keep = new Set(characters.flatMap((item) => item?.actions.flatMap((action) => [action.sha256, `preview:${action.sha256}`]) ?? []));
      const cursor = tx.objectStore("packs").openCursor();
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return;
        const size = item.value instanceof Blob ? item.value.size : item.value instanceof ArrayBuffer ? item.value.byteLength : 0;
        usage.totalBytes += size;
        if (keep.has(String(item.key))) usage.currentBytes += size;
        else {
          usage.unusedBytes += size;
          if (removeUnused) item.delete();
        }
        item.continue();
      };
    };
    tx.oncomplete = () => resolve(usage);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Count only managed character archives and previews, leaving personal data untouched. */
export function getContentCacheUsage(characterId: string): Promise<ContentCacheUsage> {
  return inspectCache(characterId);
}

/** Retain the selected character's offline artwork and remove unused cached binaries. */
export async function clearUnusedContent(characterId: string): Promise<number> {
  return (await withContentLock(() => inspectCache(characterId, true))).unusedBytes;
}

/** Constrain remotely supplied identifiers, archive URLs and resource counts. */
function validate(value: Catalog): Catalog {
  if (!value || typeof value.revision !== "string" || !Array.isArray(value.characters) || value.characters.length > 40) throw new Error("无效的角色目录");
  const ids = new Set<string>();
  for (const character of value.characters) {
    if (!ID.test(character.id) || ids.has(character.id) || typeof character.name !== "string" || !Array.isArray(character.actions) || !character.actions.length || character.actions.length > 30) throw new Error("无效的角色");
    ids.add(character.id);
    const actions = new Set<string>();
    for (const action of character.actions) {
      if (!ID.test(action.id) || actions.has(action.id) || typeof action.name !== "string" || !/^[a-f0-9]{64}$/.test(action.sha256) || action.url !== `/downloads/content/${action.sha256}.zip` || !Number.isInteger(action.frameCount) || action.frameCount < 1 || action.frameCount > 512 || !Number.isInteger(action.fps) || action.fps < 4 || action.fps > 30 || typeof action.loop !== "boolean") throw new Error("无效的动作");
      actions.add(action.id);
    }
    if (character.defaultActionId !== undefined && !ID.test(character.defaultActionId)) throw new Error("无效的默认动作");
    if (!character.actions.some((item) => item.id === (character.defaultActionId ?? "idle") && item.loop)) throw new Error("角色缺少循环播放的默认动作");
  }
  return value;
}

/** Expand frame archives off the UI thread and reject oversized entries first. */
function expand(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    let size = 0, count = 0;
    unzip(bytes, { filter: (entry) => {
      size += entry.originalSize;
      return /^frame_\d{4}\.png$/.test(entry.name) && ++count <= 512 && entry.originalSize <= 20 * 1024 * 1024 && size <= 512 * 1024 * 1024;
    } }, (error, files) => error ? reject(error) : resolve(files));
  });
}

/** Fetch immutable archives from the configured public website serving downloads. */
async function fetchPack(action: RemoteAction, onDownload?: (loaded: number, total: number) => void, forceDownload = false): Promise<ArrayBuffer> {
  const cached = forceDownload ? undefined : await read<ArrayBuffer>("packs", action.sha256);
  if (cached) return cached;
  const url = new URL(action.url, import.meta.env.VITE_SAY_PAGE_URL ?? apiBaseUrl());
  const response = await fetch(url, { headers: await desktopHeaders(), cache: forceDownload ? "reload" : "default", signal: AbortSignal.timeout(15 * 60_000) });
  if (!response.ok || Number(response.headers.get("content-length")) > 270 * 1024 * 1024) throw new Error("资源下载失败或超出大小限制");
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body?.getReader();
  let bytes: ArrayBuffer;
  if (reader) {
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    let reportedAt = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.byteLength;
        if (loaded > 270 * 1024 * 1024) throw new Error("资源包过大");
        chunks.push(value);
        if (Date.now() - reportedAt >= 100 || loaded === total) {
          onDownload?.(loaded, total);
          reportedAt = Date.now();
        }
      }
      bytes = await new Blob(chunks as BlobPart[]).arrayBuffer();
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally { reader.releaseLock(); }
  } else bytes = await response.arrayBuffer();
  if (bytes.byteLength > 270 * 1024 * 1024) throw new Error("资源包过大");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== action.sha256) throw new Error("资源完整性校验失败");
  await write("packs", action.sha256, bytes);
  return bytes;
}

/** Fetch private previews with credentials and retain them for the offline character picker. */
async function privatePreview(hash: string, online: boolean): Promise<string | undefined> {
  let blob = await read<Blob>("packs", `preview:${hash}`);
  if (!blob && online) {
    const response = await fetch(`${apiBaseUrl()}/content/files/${hash}.png`, { headers: await desktopHeaders(), signal: AbortSignal.timeout(15_000) });
    if (response.ok) {
      blob = await response.blob();
      if (blob.size > 20 * 1024 * 1024) throw new Error("预览图片过大");
      await write("packs", `preview:${hash}`, blob);
    }
  }
  return blob ? URL.createObjectURL(blob) : undefined;
}

/** Load only the selected character while retaining all published choices and working resources on failure. */
async function activate(catalog: Catalog, online: boolean, characterId: string, forceDownload = false) {
  validate(catalog);
  const selected = catalog.characters.find((item) => item.id === characterId);
  const revision = JSON.stringify([catalog.revision, selected?.id ?? ""]);
  if (revision === loadedRevision && !forceDownload) return;
  const fractions = new Map<string, number>();
  let completed = 0;
  /** Report actual download and frame-validation work across concurrent actions. */
  const report = (action: RemoteAction, fraction: number, detail: string) => {
    if (!online) return;
    fractions.set(action.id, fraction);
    const percent = selected ? Math.min(99, Math.floor([...fractions.values()].reduce((sum, value) => sum + value, 0) / selected.actions.length * 100)) : 0;
    contentProgress.value = { characterId, completed, total: selected?.actions.length ?? 0, percent, detail };
  };
  const urls: string[] = [];
  try {
    const characters: { id: string; name: string; preview?: string; defaultActionId?: string; actions: AnimationConfig[] }[] = [];
    for (const character of catalog.characters) {
      const actions: AnimationConfig[] = character.id === selected?.id ? [] : character.actions.map((action) => ({
        actionId: action.id, label: action.name, fps: action.fps, loop: action.loop, durationMs: 0, frames: [],
      }));
      const selectedActions = character.id === selected?.id ? character.actions : [];
      // Bound archive and image concurrency to avoid serial waits and excessive memory use.
      for (let start = 0; start < selectedActions.length; start += 3) {
        const batch = await Promise.allSettled(selectedActions.slice(start, start + 3).map(async (action) => {
          const previous = activeCharacter?.id === character.id ? activeCharacter.actions.find((item) => item.id === action.id) : undefined;
          const cached = !forceDownload && previous?.sha256 === action.sha256 ? getActions(character.id).find((item) => item.actionId === action.id) : undefined;
          if (cached?.frames.length) {
            urls.push(...cached.frames);
            completed++;
            report(action, 1, `已读取缓存：${action.name}`);
            return { ...cached, label: action.name, fps: action.fps, loop: action.loop };
          }
          report(action, 0, `正在读取：${action.name}`);
          const bytes = online ? await fetchPack(action, (loaded, total) => {
            const size = `${(loaded / 1024 / 1024).toFixed(1)} MB${total ? ` / ${(total / 1024 / 1024).toFixed(1)} MB` : ""}`;
            report(action, total ? Math.min(.8, loaded / total * .8) : 0, `正在下载：${action.name} · ${size}`);
          }, forceDownload) : await read<ArrayBuffer>("packs", action.sha256);
          if (!bytes) throw new Error("本地资源不完整");
          report(action, .8, `正在解压：${action.name}`);
          const files = await expand(new Uint8Array(bytes));
          const names = Object.keys(files).sort();
          if (names.length !== action.frameCount) throw new Error("资源帧数不一致");
          const frames = names.map((name) => {
            const url = URL.createObjectURL(new Blob([files[name] as BlobPart], { type: "image/png" }));
            urls.push(url);
            return url;
          });
          // Decode every frame before committing so broken artwork cannot replace working content.
          for (let index = 0; index < frames.length; index += 8) {
            await Promise.all(frames.slice(index, index + 8).map(async (frame) => {
              const image = new Image();
              image.src = frame;
              await image.decode();
              if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 2048 || image.naturalHeight > 2048) throw new Error("图片尺寸不正确");
            }));
            report(action, .8 + .2 * Math.min(index + 8, frames.length) / frames.length, `正在校验：${action.name}`);
          }
          completed++;
          report(action, 1, `已就绪：${action.name}`);
          return { actionId: action.id, label: action.name, fps: action.fps, loop: action.loop, durationMs: 0, frames };
        }));
        for (const result of batch) {
          if (result.status === "rejected") throw result.reason;
          actions.push(result.value);
        }
      }
      const defaultAction = character.actions.find((item) => item.id === (character.defaultActionId ?? "idle"));
      const preview = defaultAction
        ? character.restricted ? await privatePreview(defaultAction.sha256, online).catch(() => undefined)
          : new URL(`/downloads/content/${defaultAction.sha256}.png`, import.meta.env.VITE_SAY_PAGE_URL ?? apiBaseUrl()).href : undefined;
      if (preview?.startsWith("blob:")) urls.push(preview);
      characters.push({ id: character.id, name: character.name, preview, defaultActionId: character.defaultActionId ?? "idle", actions });
    }
    if (selected) await write("settings", `character:${selected.id}`, selected);
    if (online) await write("settings", "catalog", catalog);
    const previous = activeUrls.splice(0, activeUrls.length, ...urls);
    activeCharacter = selected;
    loadedRevision = revision;
    // Re-decoded frames must restart rendering even when the published hashes are unchanged.
    applyCharacterCatalog(JSON.stringify([selected?.id ?? "", selected, characters.find((item) => item.id === selected?.id)?.actions.map((item) => item.frames[0])]), characters);
    const retained = new Set(urls);
    previous.filter((url) => !retained.has(url)).forEach((url) => URL.revokeObjectURL(url));
  } catch (error) {
    const retained = new Set(activeUrls);
    urls.filter((url) => !retained.has(url)).forEach((url) => URL.revokeObjectURL(url));
    throw error;
  }
}

/** Restore offline resources immediately; synchronization failures leave them available. */
export async function restoreContent(characterId: string, reload = false): Promise<boolean> {
  return withContentLock(async () => {
    try {
      const catalog = await read<Catalog>("settings", "catalog");
      if (catalog) {
        try { await activate(catalog, false, characterId, reload); }
        catch (error) {
          const cached = await read<Catalog["characters"][number]>("settings", `character:${characterId}`);
          if (!cached || !catalog.characters.some((item) => item.id === characterId)) throw error;
          await activate({ ...catalog, revision: `${catalog.revision}:offline-cache`, characters: catalog.characters.map((item) => item.id === characterId ? cached : item) }, false, characterId, reload);
        }
        return !characterId || catalog.characters.some((item) => item.id === characterId);
      }
    } catch { /* Leave the character list empty when no complete published cache is available. */ }
    return false;
  });
}

/** Remove revoked choices before any artwork downloads can fail and trigger offline fallback. */
async function pruneRevoked(catalog: Catalog, characterId: string): Promise<void> {
  const cached = await read<Catalog>("settings", "catalog");
  if (!cached) return;
  const characters = cached.characters.filter((character) => catalog.characters.some((item) => item.id === character.id));
  if (characters.length === cached.characters.length) return;
  const pruned = { ...cached, revision: `${catalog.revision}:authorized-cache`, characters };
  await write("settings", "catalog", pruned);
  await activate(pruned, false, characters.some((character) => character.id === (activeCharacter?.id ?? characterId)) ? activeCharacter?.id ?? characterId : "");
}

/** Deduplicate checks for the same character and serialize selection changes within each window. */
export function syncContent(characterId: string, forceDownload = false): Promise<void> {
  if (pending) return pendingCharacterId === characterId && !forceDownload ? pending : pending.catch(() => {}).then(() => syncContent(characterId, forceDownload));
  pendingCharacterId = characterId;
  contentProgress.value = { characterId, completed: 0, total: 0, percent: 0, detail: "正在获取角色目录…" };
  return pending = withContentLock(async () => {
    await connectDesktopUser().catch(() => {});
    const response = await fetch(`${apiBaseUrl()}/content/catalog`, { headers: await desktopHeaders(), cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("无法获取角色目录");
    const json = await response.json();
    const catalog = validate(json.data);
    await pruneRevoked(catalog, characterId);
    await activate(catalog, true, characterId, forceDownload);
  }).finally(() => { pending = undefined; contentProgress.value = null; });
}

/** Listen for published revisions, including missed changes on reconnect, without polling. */
export function subscribeContent(onUpdate: () => Promise<void>): () => void {
  const source = new EventSource(`${apiBaseUrl()}/content/events`);
  let handled = "", closed = false;
  let pendingUpdate = Promise.resolve();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1000;
  /** Retry resource failures even when the SSE connection itself remains healthy. */
  const enqueue = (revision: string) => {
    pendingUpdate = pendingUpdate.then(async () => {
      if (closed || revision === handled) return;
      await onUpdate();
      handled = revision;
      retryDelay = 1000;
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }).catch(() => {
      if (closed) return;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { retryTimer = undefined; enqueue(revision); }, retryDelay);
      retryDelay = Math.min(60_000, retryDelay * 2);
    });
  };
  source.onmessage = (event) => {
    try {
      const { revision } = JSON.parse(event.data);
      if (typeof revision !== "string" || !revision) return;
      enqueue(revision);
    } catch { /* Ignore malformed events; the next reconnect snapshot can recover missed updates. */ }
  };
  return () => { closed = true; clearTimeout(retryTimer); source.close(); };
}
