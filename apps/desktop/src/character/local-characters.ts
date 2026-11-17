import { unzip, zip } from "fflate";
import { shallowRef } from "vue";
import { IS_TEST_BUILD } from "../api/client";

export interface LocalAction {
  id: string;
  name: string;
  fps: number;
  loop: boolean;
  sha256: string;
  url: string;
  frameCount: number;
  local: true;
}
export interface LocalCharacter {
  id: string;
  name: string;
  defaultActionId: string;
  actions: LocalAction[];
  local: true;
  updatedAt: string;
  bytes: number;
}
export interface LocalActionDraft { id: string; name: string; fps: number; loop: boolean; file?: File; }
export const localCharacters = shallowRef<LocalCharacter[]>([]);
let database: Promise<IDBDatabase> | undefined;
const MB = 1024 * 1024;

/** Store personal imports separately from disposable downloads and server publications. */
function db(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(IS_TEST_BUILD ? "twogether-local-dev" : "twogether-local", 1);
    request.onupgradeneeded = () => { request.result.createObjectStore("characters"); request.result.createObjectStore("packs"); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Serialize personal edits and removals across desktop windows. */
async function locked<T>(work: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("twogether-local", work) : work();
}

/** Refresh local choices without requiring a user session or network. */
export async function loadLocalCharacters(): Promise<LocalCharacter[]> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("characters"), request = tx.objectStore("characters").getAll();
    tx.oncomplete = () => { localCharacters.value = request.result; resolve(request.result); };
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Read an imported archive or thumbnail without ever using a remote URL. */
export async function readLocalPack<T>(key: string): Promise<T | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction("packs").objectStore("packs").get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Decode only bounded PNG frames and repack natural filename order for the existing player. */
export async function prepareLocalAction(file: File): Promise<{ action: Pick<LocalAction, "sha256" | "url" | "frameCount">; bytes: ArrayBuffer; preview: Blob }> {
  if (!/\.zip$/i.test(file.name) || !file.size || file.size > 64 * MB) throw new Error("每个动作请选择不超过64 MB的ZIP");
  const input = new Uint8Array(await file.arrayBuffer());
  let total = 0, count = 0, invalid = false;
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(input, { filter(entry) {
      if (entry.name.endsWith("/") || entry.name.startsWith("__MACOSX/") || entry.name.split("/").some(part => part.startsWith("."))) return false;
      if (!/\.png$/i.test(entry.name) || entry.name.includes("..") || /[\\\x00]/.test(entry.name)) { invalid = true; return false; }
      total += entry.originalSize; count++;
      if (entry.originalSize > 20 * MB || total > 128 * MB || count > 512) { invalid = true; return false; }
      return true;
    } }, (error, result) => error ? reject(error) : resolve(result));
  });
  if (invalid || !count) throw new Error("ZIP仅支持1–512张PNG，每张不超过20 MB，解压总量不超过128 MB");
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const packed: Record<string, Uint8Array> = {};
  let width = 0, height = 0;
  for (let index = 0; index < names.length; index++) {
    const frame = files[names[index]], view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    if (frame.length < 24 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(12) !== 0x49484452) throw new Error("ZIP包含无效PNG图片");
    const w = view.getUint32(16), h = view.getUint32(20);
    if (!w || !h || w > 2048 || h > 2048 || (index && (w !== width || h !== height))) throw new Error("同一动作的图片尺寸须一致，宽高均不超过2048像素");
    width = w; height = h;
    const url = URL.createObjectURL(new Blob([frame as BlobPart], { type: "image/png" })), image = new Image();
    try { image.src = url; await image.decode(); }
    finally { image.src = ""; URL.revokeObjectURL(url); }
    packed[`frame_${String(index).padStart(4, "0")}.png`] = frame;
  }
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => zip(packed, { level: 0 }, (error, result) => error ? reject(error) : resolve(result.buffer as ArrayBuffer)));
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  return { bytes, preview: new Blob([files[names[0]] as BlobPart], { type: "image/png" }), action: { sha256, url: `/downloads/content/${sha256}.zip`, frameCount: names.length } };
}

/** Commit metadata and all new archives together; collect binaries only after the last local reference. */
async function commit(characters: LocalCharacter[], packs: Map<string, ArrayBuffer | Blob>): Promise<void> {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(["characters", "packs"], "readwrite"), store = tx.objectStore("characters"), binary = tx.objectStore("packs");
    store.clear(); characters.forEach(character => store.put(character, character.id));
    packs.forEach((value, key) => binary.put(value, key));
    const keep = new Set(characters.flatMap(character => character.actions.flatMap(action => [action.sha256, `preview:${action.sha256}`])));
    const request = binary.openCursor();
    request.onsuccess = () => { const cursor = request.result; if (cursor) { if (!keep.has(String(cursor.key))) cursor.delete(); cursor.continue(); } };
    tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
  });
  localCharacters.value = characters;
}

/** Import or edit one personal character, leaving existing records intact on validation failure. */
export async function saveLocalCharacter(id: string, name: string, defaultActionId: string, drafts: LocalActionDraft[]): Promise<string> {
  name = name.trim();
  if (!name || name.length > 40 || !drafts.length || drafts.length > 30) throw new Error("填写1–40字角色名，并添加1–30个动作");
  const previous = (await loadLocalCharacters()).find(item => item.id === id);
  if (id && !previous) throw new Error("该本地角色已删除，请重新打开");
  const actions: LocalAction[] = [], packs = new Map<string, ArrayBuffer | Blob>();
  let bytes = 0;
  for (const draft of drafts) {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(draft.id) || actions.some(item => item.id === draft.id) || !draft.name.trim() || draft.name.trim().length > 40 || !Number.isInteger(draft.fps) || draft.fps < 4 || draft.fps > 30) throw new Error("动作标识须唯一，以小写字母开头；名称1–40字，帧率4–30");
    const existing = previous?.actions.find(item => item.id === draft.id);
    const prepared = draft.file ? await prepareLocalAction(draft.file) : undefined;
    if (!prepared && !existing) throw new Error(`请为「${draft.name}」选择PNG序列ZIP`);
    const action: LocalAction = { ...(prepared?.action ?? existing!), id: draft.id, name: draft.name.trim(), fps: draft.fps, loop: draft.id === defaultActionId || draft.loop, local: true };
    if (prepared) { packs.set(action.sha256, prepared.bytes); packs.set(`preview:${action.sha256}`, prepared.preview); }
    const archive = prepared?.bytes ?? await readLocalPack<ArrayBuffer>(action.sha256);
    if (!archive) throw new Error("原素材缺失，请重新选择ZIP");
    bytes += archive.byteLength;
    if (bytes > 256 * MB) throw new Error("一个本地角色的素材总量不能超过256 MB");
    actions.push(action);
  }
  if (!actions.some(item => item.id === defaultActionId)) throw new Error("请选择一个默认动作");
  return locked(async () => {
    const characters = await loadLocalCharacters();
    if (id && characters.find(item => item.id === id)?.updatedAt !== previous?.updatedAt) throw new Error("角色已被修改，请重新打开编辑");
    if (!id && characters.length >= 20) throw new Error("最多保留20个本地角色，请先删除不需要的角色");
    const character: LocalCharacter = { id: id || `local_${crypto.randomUUID().replace(/-/g, "")}`, name, defaultActionId, actions, bytes, local: true, updatedAt: crypto.randomUUID() };
    await commit([...characters.filter(item => item.id !== id), character], packs);
    return character.id;
  });
}

/** Delete only the requested personal character and its unshared local binaries. */
export async function deleteLocalCharacter(id: string): Promise<void> {
  await locked(async () => commit((await loadLocalCharacters()).filter(item => item.id !== id), new Map()));
}
