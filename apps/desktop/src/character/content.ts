import { unzip } from "fflate";
import { shallowRef } from "vue";
import { apiBaseUrl, IS_TEST_BUILD } from "../api/client";
import { connectDesktopUser, desktopHeaders } from "../desktop/user";
import { loadPetState } from "../desktop/storage";
import { applyCharacterCatalog, getActions, type AnimationConfig } from "./animations";
import { loadLocalCharacters, readLocalPack } from "./local-characters";

interface RemoteAction {
  id: string;
  name: string;
  fps: number;
  loop: boolean;
  sha256: string;
  url: string;
  preview?: string;
  frameCount: number;
  local?: boolean;
}
interface Catalog {
  revision: string;
  shareQuotes?: string[];
  characters: { id: string; name: string; shareQuotes?: string[]; restricted?: boolean; defaultActionId?: string; actions: RemoteAction[]; local?: boolean }[];
}

export interface ContentProgress {
  characterId: string;
  completed: number;
  total: number;
  percent: number;
  detail: string;
}
export const contentProgress = shallowRef<ContentProgress | null>(null);
export const contentNotice = shallowRef<{ id: string; text: string } | null>(null);

/** Acknowledge only the displayed update so a newer publication keeps its notice. */
export async function dismissContentNotice(): Promise<void> {
  const id = contentNotice.value?.id;
  await withContentLock(async () => {
    const current = await read<{ id: string; text: string }>("settings", "contentNotice");
    if (current?.id === id) await write("settings", "contentNotice", null);
    contentNotice.value = current?.id === id ? null : current ?? null;
  });
}

const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const activeUrls: string[] = [];
const actionLoads = new Map<string, Promise<void>>();
const frameBytes = new Map<string, number>();
const recentActions: string[] = [];
let pending: Promise<void> | undefined;
let pendingCharacterId: string | undefined;
let database: Promise<IDBDatabase> | undefined;
let loadedRevision = "";
let activeCharacter: Catalog["characters"][number] | undefined;
let previewGeneration = 0;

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
  previewGeneration++;
  return (await withContentLock(() => inspectCache(characterId, true))).unusedBytes;
}

/** Read readiness from keys without reading animation archives into memory. */
export async function getCharacterDownloads(): Promise<Record<string, { cached: number; total: number; ready: boolean }>> {
  const catalog = await read<Catalog>("settings", "catalog");
  const database = await db();
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const request = database.transaction("packs").objectStore("packs").getAllKeys();
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const downloaded = new Set(keys);
  return Object.fromEntries((catalog?.characters ?? []).map(character => [character.id, {
    cached: character.actions.filter(action => downloaded.has(action.sha256)).length,
    total: character.actions.length,
    ready: character.actions.some(action => action.id === (character.defaultActionId ?? "idle") && downloaded.has(action.sha256)),
  }]));
}

/** Download all published actions without switching the active pet. */
export async function downloadCharacter(characterId: string): Promise<void> {
  return withContentLock(async () => {
    const catalog = await read<Catalog>("settings", "catalog");
    const character = catalog?.characters.find(item => item.id === characterId);
    if (!character) throw new Error("角色已下架或尚未同步，请刷新角色列表");
    try {
      for (const [index, action] of character.actions.entries()) {
        contentProgress.value = { characterId, completed: index, total: character.actions.length, percent: Math.floor(index / character.actions.length * 100), detail: `正在下载：${action.name}` };
        await fetchPack(action, (loaded, total) => {
          contentProgress.value = { characterId, completed: index, total: character.actions.length, percent: Math.min(99, Math.floor((index + (total ? loaded / total : 0)) / character.actions.length * 100)), detail: `正在下载：${action.name} · ${(loaded / 1024 / 1024).toFixed(1)} MB` };
        });
      }
      await write("settings", `character:${characterId}`, character);
    } finally { contentProgress.value = null; }
  });
}

/** Reclaim inactive artwork, preserving shared archives and the selected character. */
export async function removeCharacterDownload(characterId: string): Promise<void> {
  return withContentLock(async () => {
    if ((await loadPetState()).characterId === characterId) throw new Error("请先切换伙伴，再移除下载");
    const catalog = await read<Catalog>("settings", "catalog");
    const cached = await read<Catalog["characters"][number]>("settings", `character:${characterId}`);
    const selected = catalog?.characters.find(item => item.id === characterId);
    const others = (catalog?.characters ?? []).filter(item => item.id !== characterId);
    const snapshots = await Promise.all(others.map(item => read<Catalog["characters"][number]>("settings", `character:${item.id}`)));
    const keep = new Set([...others, ...snapshots].flatMap(item => item?.actions.map(action => action.sha256) ?? []));
    const hashes = new Set([...(selected?.actions ?? []), ...(cached?.actions ?? [])].map(action => action.sha256));
    const database = await db();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(["packs", "settings"], "readwrite");
      tx.objectStore("settings").delete(`character:${characterId}`);
      for (const hash of hashes) if (!keep.has(hash)) {
        tx.objectStore("packs").delete(hash);
        tx.objectStore("packs").delete(`preview:${hash}`);
      }
      tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
    });
  });
}

/** Constrain remotely supplied identifiers, archive URLs and resource counts. */
function validate(value: Catalog): Catalog {
  if (!value || typeof value.revision !== "string" || !Array.isArray(value.characters) || value.characters.length > 40) throw new Error("无效的角色目录");
  for (const quotes of [value.shareQuotes, ...value.characters.map((item) => item.shareQuotes)]) {
    if (quotes !== undefined && (!Array.isArray(quotes) || quotes.some((line) => typeof line !== "string" || !line.trim() || /[\x00-\x1f\x7f]/.test(line)))) throw new Error("无效的分享语录");
  }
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
  if (action.local) {
    const bytes = await readLocalPack<ArrayBuffer>(action.sha256);
    if (!bytes) throw new Error("本地素材缺失，请重新导入动作");
    return bytes;
  }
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
async function privatePreview(hash: string, online: boolean, current = () => true): Promise<string | undefined> {
  let blob = await read<Blob>("packs", `preview:${hash}`);
  if (!blob && online) {
    const response = await fetch(`${apiBaseUrl()}/content/files/${hash}.png`, { headers: await desktopHeaders(), signal: AbortSignal.timeout(15_000) });
    if (response.ok) {
      blob = await response.blob();
      if (blob.size > 20 * 1024 * 1024) throw new Error("预览图片过大");
      if (!current()) return;
      await write("packs", `preview:${hash}`, blob);
    }
  }
  return blob && current() ? URL.createObjectURL(blob) : undefined;
}

/** Verify one action before replacing working frames, freeing partial results on failure. */
async function loadFrames(action: RemoteAction, online: boolean, report: (fraction: number, detail: string) => void, forceDownload = false): Promise<string[]> {
  report(0, `正在读取：${action.name}`);
  const bytes = online || action.local ? await fetchPack(action, (loaded, total) => {
    const size = `${(loaded / 1024 / 1024).toFixed(1)} MB${total ? ` / ${(total / 1024 / 1024).toFixed(1)} MB` : ""}`;
    report(total ? Math.min(.8, loaded / total * .8) : 0, `正在下载：${action.name} · ${size}`);
  }, forceDownload) : await read<ArrayBuffer>("packs", action.sha256);
  if (!bytes) throw new Error("本地尚未缓存此动作，请联网后重试");
  report(.8, `正在解压：${action.name}`);
  const files = await expand(new Uint8Array(bytes));
  const names = Object.keys(files).sort();
  if (names.length !== action.frameCount) throw new Error("资源帧数不一致");
  const frames: string[] = [];
  try {
    for (const name of names) {
      const url = URL.createObjectURL(new Blob([files[name] as BlobPart], { type: "image/png" }));
      frameBytes.set(url, files[name].byteLength); frames.push(url);
    }
    for (let index = 0; index < frames.length; index += 8) {
      await Promise.all(frames.slice(index, index + 8).map(async (frame) => {
        const image = new Image();
        image.src = frame;
        try {
          await image.decode();
          if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 2048 || image.naturalHeight > 2048) throw new Error("图片尺寸不正确");
        } finally { image.src = ""; }
      }));
      report(.8 + .2 * Math.min(index + 8, frames.length) / frames.length, `正在校验：${action.name}`);
    }
    return frames;
  } catch (error) {
    frames.forEach(discardFrame);
    throw error;
  }
}

/** Load an optional action once, retaining the current animation until the caller switches. */
export function ensureAction(characterId: string, actionId: string): Promise<void> {
  if (activeCharacter?.id === characterId && getActions(characterId).some((item) => item.actionId === actionId && item.frames.length)) return Promise.resolve();
  const key = `${characterId}:${actionId}`;
  const previous = actionLoads.get(key);
  if (previous) return previous;
  const task = withContentLock(async () => {
    if (activeCharacter?.id !== characterId) throw new Error("角色已切换，请重试");
    const action = activeCharacter.actions.find((item) => item.id === actionId);
    const target = getActions(characterId).find((item) => item.actionId === actionId);
    if (!action || !target) throw new Error("此动作已下架");
    if (target.frames.length) return;
    try {
      const frames = await loadFrames(action, true, (fraction, detail) => {
        contentProgress.value = { characterId, completed: 0, total: 1, percent: Math.min(99, Math.floor(fraction * 100)), detail };
      });
      target.frames = frames;
      activeUrls.push(...frames);
    } finally { contentProgress.value = null; }
  }).finally(() => { actionLoads.delete(key); });
  actionLoads.set(key, task);
  return task;
}

/** Release frame bookkeeping together with its object URL. */
function discardFrame(url: string): void {
  frameBytes.delete(url); URL.revokeObjectURL(url);
}

/** Discard a failed optional action so retrying reads and verifies its disk archive again. */
export function invalidateActionFrames(characterId: string, actionId: string): void {
  if (activeCharacter?.id !== characterId || actionId === (activeCharacter.defaultActionId ?? "idle")) return;
  const action = getActions(characterId).find(item => item.actionId === actionId);
  if (!action) return;
  const discarded = new Set(action.frames); action.frames = [];
  for (let index = activeUrls.length - 1; index >= 0; index--) {
    if (discarded.has(activeUrls[index])) discardFrame(activeUrls.splice(index, 1)[0]);
  }
}

/** Retain two recent optional actions within 64 MiB, protecting default and current playback. */
export function releaseActionFrames(characterId: string, actionId: string): void {
  if (activeCharacter?.id !== characterId) return;
  const defaultId = activeCharacter.defaultActionId ?? "idle";
  const previous = recentActions.indexOf(actionId);
  if (previous >= 0) recentActions.splice(previous, 1);
  if (actionId !== defaultId) recentActions.push(actionId);
  if (recentActions.length > 2) recentActions.shift();
  const actions = getActions(characterId);
  let bytes = 0;
  const keep = new Set([defaultId, actionId]);
  for (const id of [...recentActions].reverse().slice(0, 2)) {
    const size = actions.find(item => item.actionId === id)?.frames.reduce((total, url) => total + (frameBytes.get(url) ?? 0), 0) ?? 0;
    if (bytes + size <= 64 * 1024 * 1024 || id === actionId) { keep.add(id); bytes += size; }
  }
  for (const action of getActions(characterId)) {
    if (keep.has(action.actionId)) continue;
    invalidateActionFrames(characterId, action.actionId);
  }
}

/** Load only the selected character while retaining all published choices and working resources on failure. */
async function activate(catalog: Catalog, online: boolean, characterId: string, forceDownload = false) {
  validate(catalog);
  const remoteCatalog = catalog;
  const locals = await loadLocalCharacters();
  catalog = { ...catalog, characters: [...catalog.characters, ...locals] };
  const selected = catalog.characters.find((item) => item.id === characterId);
  const revision = JSON.stringify([catalog.revision, locals.map(item => [item.id, item.updatedAt]), selected?.id ?? ""]);
  if (revision === loadedRevision && !forceDownload) return;
  let completed = 0;
  /** Report default-action readiness before exposing optional actions. */
  const report = (fraction: number, detail: string) => {
    if (!online) return;
    const percent = Math.min(99, Math.floor(fraction * 100));
    contentProgress.value = { characterId, completed, total: selected ? 1 : 0, percent, detail };
  };
  const urls: string[] = [];
  try {
    const characters: { id: string; name: string; preview?: string; shareQuotes?: string[]; defaultActionId?: string; actions: AnimationConfig[] }[] = [];
    for (const character of catalog.characters) {
      const actions: AnimationConfig[] = character.id === selected?.id ? [] : character.actions.map((action) => ({
        actionId: action.id, label: action.name, fps: action.fps, loop: action.loop, durationMs: 0, frames: [],
      }));
      const selectedActions = character.id === selected?.id ? character.actions.filter((item) => item.id === (character.defaultActionId ?? "idle")) : [];
      for (const action of selectedActions) {
        const previous = activeCharacter?.id === character.id ? activeCharacter.actions.find((item) => item.id === action.id) : undefined;
        const cached = !forceDownload && previous?.sha256 === action.sha256 ? getActions(character.id).find((item) => item.actionId === action.id) : undefined;
        if (cached?.frames.length) {
          urls.push(...cached.frames);
          completed++;
          report(1, `已读取缓存：${action.name}`);
          actions.push({ ...cached, label: action.name, fps: action.fps, loop: action.loop });
          continue;
        }
        const frames = await loadFrames(action, online, report, forceDownload);
        urls.push(...frames);
        completed++;
        report(1, `已就绪：${action.name}`);
        actions.push({ actionId: action.id, label: action.name, fps: action.fps, loop: action.loop, durationMs: 0, frames });
      }
      if (character.id === selected?.id) {
        for (const action of character.actions) {
          if (actions.some((item) => item.actionId === action.id)) continue;
          const previous = activeCharacter?.id === character.id ? activeCharacter.actions.find((item) => item.id === action.id) : undefined;
          const frames = !forceDownload && previous?.sha256 === action.sha256 ? getActions(character.id).find((item) => item.actionId === action.id)?.frames ?? [] : [];
          urls.push(...frames);
          actions.push({ actionId: action.id, label: action.name, fps: action.fps, loop: action.loop, durationMs: 0, frames });
        }
      }
      const defaultAction = character.actions.find((item) => item.id === (character.defaultActionId ?? "idle"));
      const preview = defaultAction
        ? character.local ? await readLocalPack<Blob>(`preview:${defaultAction.sha256}`).then(blob => blob ? URL.createObjectURL(blob) : undefined)
          : character.restricted ? await privatePreview(defaultAction.sha256, false).catch(() => undefined)
          : new URL(`/downloads/content/${defaultAction.sha256}.png`, import.meta.env.VITE_SAY_PAGE_URL ?? apiBaseUrl()).href : undefined;
      if (preview?.startsWith("blob:")) urls.push(preview);
      characters.push({ id: character.id, name: character.name, shareQuotes: character.shareQuotes, preview, defaultActionId: character.defaultActionId ?? "idle", actions });
    }
    if (selected && !selected.local) await write("settings", `character:${selected.id}`, selected);
    if (online) await write("settings", "catalog", remoteCatalog);
    const previous = activeUrls.splice(0, activeUrls.length, ...urls);
    if (activeCharacter?.id !== selected?.id || forceDownload) recentActions.length = 0;
    activeCharacter = selected;
    loadedRevision = revision;
    // Re-decoded frames must restart rendering even when the published hashes are unchanged.
    const playbackRevision = JSON.stringify([selected?.id ?? "", selected, characters.find((item) => item.id === selected?.id)?.actions.map((item) => item.frames[0])]);
    applyCharacterCatalog(playbackRevision, characters, catalog.shareQuotes);
    const retained = new Set(urls);
    previous.filter((url) => !retained.has(url)).forEach(discardFrame);
    const generation = ++previewGeneration;
    // Picker thumbnails must never delay the selected default or action download queue.
    if (online) void (async () => {
      for (const character of catalog.characters) {
        if (generation !== previewGeneration) return;
        const choice = characters.find((item) => item.id === character.id)!;
        if (character.local || !character.restricted || choice.preview) continue;
        const action = character.actions.find((item) => item.id === (character.defaultActionId ?? "idle"))!;
        const preview = await privatePreview(action.sha256, true, () => generation === previewGeneration).catch(() => undefined);
        if (!preview) continue;
        if (generation !== previewGeneration) { URL.revokeObjectURL(preview); return; }
        choice.preview = preview;
        activeUrls.push(preview);
        applyCharacterCatalog(playbackRevision, [...characters], catalog.shareQuotes);
      }
    })().catch(() => {});
  } catch (error) {
    const retained = new Set(activeUrls);
    urls.filter((url) => !retained.has(url)).forEach(discardFrame);
    throw error;
  }
}

/** Restore offline resources immediately; synchronization failures leave them available. */
export async function restoreContent(characterId: string, reload = false): Promise<boolean> {
  return withContentLock(async () => {
    try {
      contentNotice.value = await read("settings", "contentNotice") ?? null;
      const catalog = await read<Catalog>("settings", "catalog") ?? { revision: "local", characters: [] };
      if (catalog) {
        try { await activate(catalog, false, characterId, reload); }
        catch (error) {
          const cached = await read<Catalog["characters"][number]>("settings", `character:${characterId}`);
          if (!cached || !catalog.characters.some((item) => item.id === characterId)) throw error;
          await activate({ ...catalog, revision: `${catalog.revision}:offline-cache`, characters: catalog.characters.map((item) => item.id === characterId ? cached : item) }, false, characterId, reload);
        }
        return !characterId || !!activeCharacter;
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
  const selected = activeCharacter?.id ?? characterId;
  const personal = (await loadLocalCharacters()).some(character => character.id === selected);
  await activate(pruned, false, personal || characters.some(character => character.id === selected) ? selected : "");
}

/** Deduplicate checks for the same character and serialize selection changes within each window. */
export function syncContent(characterId: string, forceDownload = false): Promise<void> {
  if (pending) return pendingCharacterId === characterId && !forceDownload ? pending : pending.catch(() => {}).then(() => syncContent(characterId, forceDownload));
  pendingCharacterId = characterId;
  contentProgress.value = { characterId, completed: 0, total: 0, percent: 0, detail: "正在获取角色目录…" };
  return pending = withContentLock(async () => {
    contentNotice.value = await read("settings", "contentNotice") ?? null;
    const previous = await read<Catalog>("settings", "catalog");
    await connectDesktopUser().catch(() => {});
    const response = await fetch(`${apiBaseUrl()}/content/catalog`, { headers: await desktopHeaders(), cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("无法获取角色目录");
    const json = await response.json();
    const catalog = validate(json.data);
    await pruneRevoked(catalog, characterId);
    await activate(catalog, true, characterId, forceDownload);
    if (previous && JSON.stringify(previous.characters) !== JSON.stringify(catalog.characters)) {
      const notice = { id: catalog.revision, text: "伙伴资源已更新，可在「角色管理」查看和下载" };
      await write("settings", "contentNotice", notice);
      contentNotice.value = notice;
    }
  }).finally(() => { pending = undefined; contentProgress.value = null; });
}

/** Follow publications immediately and recheck once a minute if a push is missed. */
export function subscribeContent(onUpdate: () => Promise<void>): () => void {
  const source = new EventSource(`${apiBaseUrl()}/content/events`);
  let handled = "", closed = false;
  let pendingUpdate = Promise.resolve();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1000;
  let check = 0;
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
  const checkTimer = setInterval(() => enqueue(`check:${++check}`), 60_000);
  return () => { closed = true; clearTimeout(retryTimer); clearInterval(checkTimer); source.close(); };
}
