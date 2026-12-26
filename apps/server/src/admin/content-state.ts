import { BadRequestException, HttpException, NotFoundException } from "@nestjs/common";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { unzipSync, zipSync } from "fflate";
import { imageSize } from "image-size";
import { Worker } from "node:worker_threads";
import { BUILTIN_HOLIDAYS, DEFAULT_HOLIDAY_REMOTE, HOLIDAY_DATE_RE, HOLIDAY_TIME_RE, normalizeHolidayRemote, type HolidayGreetingRemote } from "@twogether/shared";
import type { AdminState, ContentAction, ContentCatalog, ContentCharacter, DeveloperInfo, Release } from "./content.types";

const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const PLATFORMS = ["windows-x86_64", "darwin-universal", "darwin-x86_64", "darwin-aarch64", "linux-x86_64"];
const REMOVED_BUILTIN_ACTIONS: Record<string, string> = {
  "male/heart": "406aba2eed3b31f2b5980b464a0c36e625a06d9f7c5171f88686e6a0d17a29cc",
  "male/wave": "eb792ef9e320d3bd06aa9f2e62e4bc5759dfcc4e7d6dd5fd15c48e2deeda3c0b",
  "female/wave": "c6cb623d7da59b003649cc67b9170c8ac97b7a10adf5ca065f35caabe3ea6580",
};
export const DEFAULT_INSTRUCTIONS = "Windows：下载安装包后双击安装。\nmacOS：下载通用版 DMG，打开后将 TwoGether 拖入应用程序文件夹，适用于 Intel 和苹果 M 系列芯片。";
const PLATFORM_INSTRUCTIONS: Record<string, string> = {
  "windows-x86_64": "下载 .exe 安装包，双击并按提示完成安装。",
  "darwin-universal": "下载通用版 .dmg，打开后将 TwoGether 拖入应用程序文件夹。适用于 Intel 和苹果 M 系列芯片。",
  "darwin-x86_64": "下载 Intel 版应用压缩包，解压后将 TwoGether 拖入应用程序文件夹。",
  "darwin-aarch64": "下载 Apple Silicon 版应用压缩包，解压后将 TwoGether 拖入应用程序文件夹。",
  "linux-x86_64": "下载并解压 .AppImage.tar.gz，为 AppImage 文件添加可执行权限后运行。",
};
const PUBLIC_KEY = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDcxOEFFOEU3RUIwMjFGMEUKUldRT0h3THI1K2lLY1NJb241RlcyZWRjdlp3L0UwcGRqUHp6OFgrSFV0WERuSm1idkhudmRVdnkK";

/** Reject malformed management input before it reaches persisted state. */
function text(value: unknown, max: number, required = true): string {
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) throw new BadRequestException("字段内容或长度不正确");
  return value.trim();
}

/** Validate IDs used by desktop messages and public resource manifests. */
function id(value: unknown): string {
  const result = text(value, 40);
  if (!ID.test(result)) throw new BadRequestException("标识须以小写字母开头，仅含字母、数字、下划线和短横线");
  return result;
}

/** Reject empty entries and control characters before saving share copy. */
function shareQuotes(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((line) => typeof line !== "string" || !line.trim() || /[\x00-\x1f\x7f]/.test(line))) throw new BadRequestException("语录须为非空文字，不能包含控制字符");
  return value.map((line: string) => line.trim());
}

/** Apply existing content validation to a single database transaction's detached state. */
export class ContentState {
  readonly downloads = resolve(process.env.DOWNLOADS_DIR || "../say/downloads");
  readonly obsoleteFiles: string[] = [];

  constructor(private readonly state: AdminState) {}

  /** Run expensive upload validation and file writes off the HTTP thread, under the existing database lock. */
  async processUpload<M extends "uploadAction" | "uploadRelease">(method: M, args: Parameters<ContentState[M]>): Promise<ReturnType<ContentState[M]>> {
    const worker = new Worker(join(__dirname, "content-upload.worker.js"), { workerData: { state: this.state, method, args } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<ReturnType<ContentState[M]>>((resolve, reject) => {
        // Stop before the management transaction's 60-second timeout, including on worker failure.
        timer = setTimeout(() => reject(new Error("Upload processing timed out")), 45_000);
        worker.once("error", reject);
        worker.once("exit", () => reject(new Error("Upload worker exited before completion")));
        worker.once("message", (message) => {
          if (message.error) return reject(new HttpException(message.error.response, message.error.status));
          Object.assign(this.state, message.state);
          this.obsoleteFiles.push(...message.obsoleteFiles);
          resolve(message.result);
        });
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  }

  /** Repair legacy content once while importing it into the database. */
  prepareLegacy() {
    this.state.developer ??= { name: "TwoGether 开发者", email: "605756936@qq.com", wechatQr: "", qqQr: "" };
    this.restorePublishedReleases();
    // Update only the old built-in copy, preserving administrator-edited instructions.
    if (["Windows：下载安装包后双击安装。\nmacOS：下载对应芯片版本，将 TwoGether 拖入应用程序文件夹。", "Windows：下载安装包后双击安装。\nmacOS：安装包发布后，下载对应芯片版本，将 TwoGether 拖入应用程序文件夹。"].includes(this.state.instructions)) this.state.instructions = DEFAULT_INSTRUCTIONS;
    for (const release of this.state.releases) release.instructions ??= this.state.instructions;
    // Existing characters keep idle as their default without changing published artwork.
    for (const character of [...this.state.characters, ...this.state.catalog.characters]) {
      character.accessMode ??= character.restricted ? "invite" : "public";
      if (!character.defaultActionId && character.actions.some((action) => action.id === "idle")) character.defaultActionId = "idle";
    }
    this.removeBuiltinActions();
  }

  /** Retire the three original animations while preserving administrator-uploaded replacements. */
  private removeBuiltinActions() {
    for (const characters of [this.state.characters, this.state.catalog.characters]) {
      for (const character of characters) {
        const actions = character.actions.filter((action) => REMOVED_BUILTIN_ACTIONS[`${character.id}/${action.id}`] !== action.sha256);
        if (actions.length === character.actions.length) continue;
        character.actions = actions;
        if (!actions.some((action) => action.id === (character.defaultActionId ?? "idle"))) {
          const fallback = actions.find((action) => action.id === "idle" && action.enabled) ?? actions.find((action) => action.enabled);
          character.defaultActionId = fallback?.id;
          if (fallback) fallback.loop = true;
        }
        if (characters === this.state.catalog.characters) this.state.catalog.revision = randomUUID();
      }
    }
  }

  /** Recover current releases when downloads survived a reset of management data. */
  private restorePublishedReleases() {
    const latest = this.state.latest;
    if (!latest) return;
    const mac = latest.platforms["darwin-aarch64"], intel = latest.platforms["darwin-x86_64"];
    const universal = mac && intel && mac.url === intel.url && mac.signature === intel.signature;
    for (const [target, artifact] of Object.entries(latest.platforms)) {
      if (!PLATFORMS.includes(target) || (universal && target === "darwin-x86_64")) continue;
      const platform = universal && target === "darwin-aarch64" ? "darwin-universal" : target;
      const url = new URL(artifact.url, "https://twogether.dacongya.cn").pathname;
      if (!/^\/downloads\/[^/\\]+$/.test(url)) continue;
      const existing = this.state.releases.find((item) => item.version === latest.version && item.platform === platform && (item.url === url || item.url === artifact.url));
      if (existing) { existing.publishedAt ||= latest.pub_date; continue; }
      const title = latest.title || "";
      const notes = title && latest.notes.startsWith(`${title}\n\n`) ? latest.notes.slice(title.length + 2) : latest.notes;
      const release: Release = { id: randomUUID(), version: latest.version, platform, title, notes, url, signature: artifact.signature, createdAt: latest.pub_date, publishedAt: latest.pub_date };
      const installer = latest.installers?.[platform];
      if (installer) {
        const installerUrl = new URL(installer.url, "https://twogether.dacongya.cn").pathname;
        if (/^\/downloads\/[^/\\]+$/.test(installerUrl)) release.installerUrl = installerUrl;
      }
      this.state.releases.unshift(release);
    }
  }

  /** Return a detached snapshot to avoid accidental mutations by request handlers. */
  snapshot() { return { ...structuredClone(this.state), latest: this.publishedInfo(), defaultInstructions: PLATFORM_INSTRUCTIONS, builtinHolidays: BUILTIN_HOLIDAYS.map(({ id, name, greetings }) => ({ id, name, example: greetings[0] ?? "" })) }; }

  /** Expose only the last published content to public clients. */
  catalog(): ContentCatalog { return structuredClone(this.state.catalog); }

  /** Return current download links and installation copy for the public website. */
  downloadInfo() {
    const latest = this.publishedInfo();
    const packages: Record<string, { url: string; version: string; notes: string; instructions: string }> = {};
    if (latest) for (const [target, artifact] of Object.entries(latest.platforms)) {
      const mac = target.startsWith("darwin");
      const universal = mac && latest.installers?.["darwin-universal"] && latest.platforms["darwin-aarch64"]?.url === latest.platforms["darwin-x86_64"]?.url;
      if (universal && target === "darwin-x86_64") continue;
      const platform = universal ? "darwin-universal" : target;
      packages[platform] = {
        url: universal ? latest.installers![platform].url : artifact.url,
        version: artifact.version ?? latest.version, notes: artifact.notes ?? latest.notes,
        instructions: artifact.instructions || PLATFORM_INSTRUCTIONS[platform] || "",
      };
    }
    return { latest: this.updateInfo(), packages, instructions: this.state.instructions };
  }

  /** Share contact details with all clients using this deployment's image URLs. */
  developerInfo(): DeveloperInfo {
    const developer = { ...this.state.developer };
    for (const field of ["wechatQr", "qqQr"] as const) if (developer[field]) developer[field] = this.publicUrl(developer[field]);
    return developer;
  }

  /** 返回可下发给桌面的节日祝福配置（未配置时默认关闭）。 */
  holidayGreeting(): HolidayGreetingRemote {
    return structuredClone(this.state.holidayGreeting ?? DEFAULT_HOLIDAY_REMOTE);
  }

  /** 校验并保存管理端节日祝福配置，非法输入直接拒绝。 */
  putHolidayGreeting(body: Record<string, unknown>): HolidayGreetingRemote {
    if (typeof body?.enabled !== "boolean") throw new BadRequestException("启用状态不正确");
    if (typeof body.time !== "string" || !HOLIDAY_TIME_RE.test(body.time)) throw new BadRequestException("祝福时间格式应为 HH:mm");
    if (body.greetings !== undefined && (typeof body.greetings !== "object" || body.greetings === null || Array.isArray(body.greetings))) throw new BadRequestException("祝福语格式不正确");
    if (body.customFestivals !== undefined && !Array.isArray(body.customFestivals)) throw new BadRequestException("自定义节日格式不正确");
    for (const item of (body.customFestivals as unknown[] | undefined) ?? []) {
      const festival = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      if (typeof festival.name !== "string" || !festival.name.trim() || festival.name.trim().length > 20) throw new BadRequestException("自定义节日名称须为1-20字");
      if (typeof festival.date !== "string" || !HOLIDAY_DATE_RE.test(festival.date)) throw new BadRequestException("自定义节日日期格式应为 MM-DD");
    }
    this.state.holidayGreeting = normalizeHolidayRemote(body);
    return this.holidayGreeting();
  }

  /** Save contact details and optional immutable PNG/JPEG contact codes. */
  putDeveloper(body: Record<string, unknown>, files: Partial<Record<"wechatQr" | "qqQr", Express.Multer.File[]>> = {}) {
    const developer = { ...this.state.developer, name: text(body.name, 80), email: text(body.email, 254, false) };
    if (developer.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(developer.email)) throw new BadRequestException("联系邮箱格式不正确");
    const images: { path: string; bytes: Buffer }[] = [];
    for (const field of ["wechatQr", "qqQr"] as const) {
      if (body[`remove${field}`] === "true") developer[field] = "";
      const file = files[field]?.[0];
      if (!file) continue;
      const bytes = readFileSync(file.path);
      const label = field === "wechatQr" ? "微信联系二维码" : "QQ 联系二维码";
      let image: ReturnType<typeof imageSize>;
      try { image = imageSize(bytes); }
      catch { throw new BadRequestException(`${label}：无法识别图片，请上传有效的 JPG 或 PNG 文件`); }
      if (image.type !== "png" && image.type !== "jpg") throw new BadRequestException(`${label}：实际格式为 ${image.type?.toUpperCase() || "未知"}，请上传 JPG 或 PNG 文件`);
      if (!image.width || !image.height || image.width > 2048 || image.height > 2048) throw new BadRequestException(`${label}：当前尺寸 ${image.width}×${image.height}px，宽高均不能超过2048px`);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const filename = `contact-${hash}.${image.type}`;
      images.push({ path: join(this.downloads, filename), bytes });
      developer[field] = `/downloads/${filename}`;
    }
    for (const image of images) if (!existsSync(image.path)) writeFileSync(image.path, image.bytes);
    this.state.developer = developer;
    return this.developerInfo();
  }

  /** Serve package URLs from this deployment even when imported metadata names another origin. */
  private publishedInfo(): AdminState["latest"] {
    const latest = structuredClone(this.state.latest);
    if (!latest) return null;
    for (const item of Object.values(latest.platforms)) {
      item.version ??= latest.version;
      item.title ??= latest.title || "";
      item.notes ??= latest.notes;
      item.instructions ??= this.state.instructions;
      item.pub_date ??= latest.pub_date;
    }
    for (const item of [...Object.values(latest.platforms), ...Object.values(latest.installers || {})]) item.url = this.publicUrl(item.url);
    return latest;
  }

  /** Select one platform's published copy; legacy manifests contain only one version. */
  updateInfo(platform?: string): AdminState["latest"] {
    const latest = this.publishedInfo();
    if (!latest) return null;
    const artifact = platform ? latest.platforms[platform] : undefined;
    if (platform && !artifact) return null;
    const version = artifact?.version ?? latest.version;
    const platforms = Object.fromEntries(Object.entries(latest.platforms).filter(([, item]) => (item.version ?? latest.version) === version));
    const installers = Object.fromEntries(Object.entries(latest.installers ?? {}).filter(([target]) => target === "darwin-universal"
      ? platforms["darwin-aarch64"] && platforms["darwin-aarch64"].url === platforms["darwin-x86_64"]?.url
      : platforms[target]));
    return { ...latest, version, title: artifact?.title ?? latest.title, notes: artifact?.notes ?? latest.notes, pub_date: artifact?.pub_date ?? latest.pub_date, platforms, installers };
  }

  /** Resolve published download paths against the configured local or production website. */
  private publicUrl(value: string): string {
    const origin = new URL(process.env.PUBLIC_ORIGIN || "https://twogether.dacongya.cn").origin;
    const url = new URL(value, origin);
    if (!url.pathname.startsWith("/downloads/")) throw new BadRequestException("无效的安装包下载地址");
    return origin + url.pathname;
  }

  /** Find an editable character by stable identifier. */
  private character(characterId: string): ContentCharacter {
    const character = this.state.characters.find((item) => item.id === characterId);
    if (!character) throw new NotFoundException("角色不存在");
    return character;
  }

  /** Create or update a character without replacing its uploaded actions. */
  putCharacter(characterId: string, body: Record<string, unknown>) {
    id(characterId);
    const name = text(body.name, 40);
    if (!["male", "female"].includes(String(body.gender)) || typeof body.enabled !== "boolean") throw new BadRequestException("角色性别或启用状态不正确");
    if (body.restricted !== undefined && typeof body.restricted !== "boolean") throw new BadRequestException("角色访问权限不正确");
    let character = this.state.characters.find((item) => item.id === characterId);
    const accessMode = body.accessMode ?? (body.restricted === undefined ? character?.accessMode ?? (character?.restricted ? "invite" : "public") : body.restricted ? "invite" : "public");
    if (!["public", "request", "invite"].includes(String(accessMode))) throw new BadRequestException("角色开放范围不正确");
    const quotes = body.shareQuotes === undefined ? character?.shareQuotes ?? [] : shareQuotes(body.shareQuotes);
    if (!character) {
      if (this.state.characters.length >= 40) throw new BadRequestException("角色数量上限为40");
      character = { id: characterId, name, gender: body.gender as "male" | "female", enabled: body.enabled, restricted: body.restricted === true, actions: [] };
      this.state.characters.push(character);
    } else Object.assign(character, { name, gender: body.gender, enabled: body.enabled, restricted: body.restricted ?? character.restricted ?? false });
    character.accessMode = accessMode as ContentCharacter["accessMode"];
    character.restricted = accessMode !== "public";
    character.shareQuotes = quotes;
    return character;
  }

  /** Reorder the complete draft without accepting stale, duplicate or foreign identifiers. */
  reorderCharacters(body: Record<string, unknown>) {
    const ids = body.characterIds;
    if (!Array.isArray(ids) || ids.length !== this.state.characters.length || new Set(ids).size !== ids.length || ids.some((value) => typeof value !== "string" || !this.state.characters.some((item) => item.id === value))) throw new BadRequestException("角色列表已变化，请刷新后重新排序");
    this.state.characters = ids.map((value) => this.character(value));
    return { ok: true };
  }

  /** Delete a draft character; published clients retain it until the next publish. */
  deleteCharacter(characterId: string) {
    this.character(characterId);
    this.state.characters = this.state.characters.filter((item) => item.id !== characterId);
  }

  /** Validate PNG frames and write an immutable, content-addressed animation archive. */
  uploadAction(characterId: string, actionId: string, body: Record<string, unknown>, path: string) {
    const character = this.character(characterId);
    id(actionId);
    if (character.actions.length >= 30 && !character.actions.some((item) => item.id === actionId)) throw new BadRequestException("每个角色最多30个动作");
    const isDefault = body.isDefault === true || body.isDefault === "true" || (character.defaultActionId ?? "idle") === actionId;
    const metadata = this.actionMetadata(body, isDefault);
    let files: Record<string, Uint8Array>;
    try {
      let total = 0, count = 0;
      files = unzipSync(readFileSync(path), { filter: (entry) => {
        if (entry.name.startsWith("__MACOSX/") || entry.name.endsWith("/")) return false;
        if (entry.name.includes("..") || entry.name.includes("\\") || entry.name.startsWith("/")) throw new Error("path");
        if (!/\.png$/i.test(entry.name)) return false;
        total += entry.originalSize;
        if (++count > 512 || entry.originalSize > 20 * 1024 * 1024 || total > 512 * 1024 * 1024) throw new Error("size");
        return true;
      } });
    } catch { throw new BadRequestException("ZIP 无效，最多512帧、单帧20MB、解压后512MB"); }
    const names = Object.keys(files).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    if (!names.length) throw new BadRequestException("ZIP 中没有 PNG 图片");
    const frames: Record<string, Uint8Array> = {};
    let dimensions = "";
    names.forEach((name, index) => {
      const png = Buffer.from(files[name]);
      if (png.length < 33 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || png.subarray(12, 16).toString() !== "IHDR") throw new BadRequestException("文件不是有效的 PNG 图片");
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      if (!width || !height || width > 2048 || height > 2048) throw new BadRequestException("图片宽高须在1至2048之间");
      const size = `${width}x${height}`;
      if (dimensions && dimensions !== size) throw new BadRequestException("同一个动作的所有图片尺寸必须一致");
      dimensions = size;
      frames[`frame_${String(index + 1).padStart(4, "0")}.png`] = png;
    });
    const archive = zipSync(frames, { level: 0, mtime: new Date("2020-01-01T00:00:00Z") });
    if (archive.byteLength > 270 * 1024 * 1024) throw new BadRequestException("动作打包后不能超过270MB，请减少帧数或压缩 PNG 图片后重新上传");
    const sha256 = createHash("sha256").update(archive).digest("hex");
    if (!existsSync(join(this.downloads, "content", `${sha256}.zip`))) writeFileSync(join(this.downloads, "content", `${sha256}.zip`), archive);
    if (!existsSync(join(this.downloads, "content", `${sha256}.png`))) writeFileSync(join(this.downloads, "content", `${sha256}.png`), files[names[0]]);
    const action: ContentAction = { id: actionId, ...metadata, sha256, frameCount: names.length, url: `/downloads/content/${sha256}.zip`, preview: `/downloads/content/${sha256}.png` };
    const index = character.actions.findIndex((item) => item.id === actionId);
    if (isDeepStrictEqual(character.actions[index], action) && (!isDefault || character.defaultActionId === actionId)) return character.actions[index];
    if (index < 0) character.actions.push(action);
    else character.actions[index] = action;
    if (isDefault) character.defaultActionId = actionId;
    return action;
  }

  /** Validate playback metadata shared by uploads and metadata-only changes. */
  private actionMetadata(body: Record<string, unknown>, isDefault = false) {
    const fps = Number(body.fps);
    if (!Number.isInteger(fps) || fps < 4 || fps > 30) throw new BadRequestException("帧率范围为4至30");
    if (![true, false, "true", "false"].includes(body.loop as boolean) || ![true, false, "true", "false"].includes(body.enabled as boolean)) throw new BadRequestException("循环或启用状态不正确");
    if (body.isDefault !== undefined && ![true, false, "true", "false"].includes(body.isDefault as boolean)) throw new BadRequestException("默认动作设置不正确");
    return { name: text(body.name, 40), fps, loop: isDefault || body.loop === true || body.loop === "true", enabled: isDefault || body.enabled === true || body.enabled === "true" };
  }

  /** Change action labels and playback without reuploading artwork. */
  putAction(characterId: string, actionId: string, body: Record<string, unknown>) {
    const character = this.character(characterId);
    const action = character.actions.find((item) => item.id === actionId);
    if (!action) throw new NotFoundException("动作不存在");
    const isDefault = body.isDefault === true || body.isDefault === "true" || (character.defaultActionId ?? "idle") === actionId;
    Object.assign(action, this.actionMetadata(body, isDefault));
    if (isDefault) character.defaultActionId = actionId;
    return action;
  }

  /** Remove an action from the draft while keeping immutable published archives. */
  deleteAction(characterId: string, actionId: string) {
    const character = this.character(characterId);
    character.actions = character.actions.filter((item) => item.id !== actionId);
    if ((character.defaultActionId ?? "idle") === actionId) {
      const fallback = character.actions.find((item) => item.enabled && item.id === "idle") ?? character.actions.find((item) => item.enabled);
      character.defaultActionId = fallback?.id;
      if (fallback) fallback.loop = true;
    }
  }

  /** Save common copy as a draft alongside character changes. */
  putShareQuotes(body: Record<string, unknown>) {
    this.state.shareQuotes = shareQuotes(body.shareQuotes);
    return { shareQuotes: this.state.shareQuotes };
  }

  /** Publish a complete character snapshot with an enabled looping default action. */
  publish() {
    const characters = structuredClone(this.state.characters).filter((item) => item.enabled);
    for (const character of characters) {
      character.actions = character.actions.filter((item) => item.enabled);
      if (!character.actions.some((item) => item.id === (character.defaultActionId ?? "idle") && item.loop)) throw new BadRequestException(`${character.name} 需要设置一个已启用、循环播放的默认动作`);
    }
    const previous = this.state.catalog.characters;
    const quotes = this.state.shareQuotes ?? [];
    if (isDeepStrictEqual(previous, characters) && isDeepStrictEqual(this.state.catalog.shareQuotes ?? [], quotes)) return this.catalog();
    this.state.catalog = { revision: randomUUID(), shareQuotes: structuredClone(quotes), characters };
    return this.catalog();
  }

  /** Verify the Tauri Minisign artifact signature against the client's public key. */
  private verifyInstaller(path: string, signature: string) {
    try {
      const pub = Buffer.from(Buffer.from(process.env.UPDATER_PUBLIC_KEY || PUBLIC_KEY, "base64").toString().trim().split(/\r?\n/)[1], "base64");
      const sig = Buffer.from(Buffer.from(signature, "base64").toString().trim().split(/\r?\n/)[1], "base64");
      if (pub.length !== 42 || sig.length !== 74 || !pub.subarray(2, 10).equals(sig.subarray(2, 10))) throw new Error();
      const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub.subarray(10)]), format: "der", type: "spki" });
      const bytes = readFileSync(path);
      const algorithm = sig.subarray(0, 2).toString();
      if (algorithm !== "Ed" && algorithm !== "ED") throw new Error();
      const message = algorithm === "ED" ? createHash("blake2b512").update(bytes).digest() : bytes;
      if (!verify(null, message, key, sig.subarray(10))) throw new Error();
    } catch { throw new BadRequestException("安装包签名校验失败，请使用本项目签名的安装包和对应 .sig 内容"); }
  }

  /** Store a signed installer, replacing a matching version and platform if present. */
  uploadRelease(body: Record<string, unknown>, path: string, originalName: string, installer?: { path: string; originalname: string }) {
    const version = text(body.version, 30);
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new BadRequestException("版本号格式为 0.1.4");
    const platform = text(body.platform, 40);
    if (!PLATFORMS.includes(platform)) throw new BadRequestException("不支持的平台");
    const title = text(body.title, 120, false), notes = text(body.notes, 12_000, false);
    const instructions = text(body.instructions ?? "", 12_000, false);
    const signature = text(body.signature, 4096);
    const extension = platform.startsWith("windows") ? ".exe" : platform.startsWith("darwin") ? ".app.tar.gz" : ".AppImage.tar.gz";
    if (!originalName.endsWith(extension)) throw new BadRequestException(`该平台需要 ${extension} 更新包`);
    if (platform === "darwin-universal" && !installer) throw new BadRequestException("请选择 macOS 通用版 DMG 安装包");
    if (installer) {
      if (platform !== "darwin-universal" || !installer.originalname.endsWith(".dmg")) throw new BadRequestException("仅 macOS 通用版可上传 DMG 安装包");
      const descriptor = openSync(installer.path, "r");
      try {
        const size = fstatSync(descriptor).size, trailer = Buffer.alloc(4);
        if (size < 512 || readSync(descriptor, trailer, 0, 4, size - 512) !== 4 || trailer.toString() !== "koly") throw new BadRequestException("请选择有效的 DMG 安装包");
      } finally { closeSync(descriptor); }
    }
    this.verifyInstaller(path, signature);
    const target = platform === "darwin-universal" ? "darwin-aarch64" : platform;
    const published = this.state.latest?.platforms[target];
    const current = (published?.version ?? this.state.latest?.version) === version ? published?.url : undefined;
    const matching = (item: Release) => item.version === version && item.platform === platform;
    const existing = this.state.releases.find((item) => matching(item) && current?.endsWith(item.url))
      ?? this.state.releases.find(matching);
    const releaseId = existing?.id ?? randomUUID();
    const filename = `TwoGether_${version}_${platform}_${randomUUID()}${extension}`;
    // Uploads and downloads can be on different Docker filesystems.
    copyFileSync(path, join(this.downloads, filename));
    const release: Release = { id: releaseId, version, platform, title, notes, instructions, signature, url: `/downloads/${filename}`, createdAt: new Date().toISOString(), publishedAt: existing?.publishedAt };
    if (installer) {
      const installerName = `TwoGether_${version}_universal_${randomUUID()}.dmg`;
      copyFileSync(installer.path, join(this.downloads, installerName));
      release.installerUrl = `/downloads/${installerName}`;
    }
    if (existing) this.state.releases.splice(this.state.releases.indexOf(existing), 1);
    this.state.releases.unshift(release);
    if (existing) {
      for (const url of [existing.url, existing.installerUrl]) {
        const publishedUrls = [...Object.values(this.state.latest?.platforms ?? {}), ...Object.values(this.state.latest?.installers ?? {})].map((item) => item.url);
        if (url && !publishedUrls.some((item) => item.endsWith(url)) && /^\/downloads\/[^/\\]+$/.test(url)) this.obsoleteFiles.push(join(this.downloads, url.slice("/downloads/".length)));
      }
    }
    return release;
  }

  /** Update release copy before or after publication; publishing applies it to clients. */
  putRelease(releaseId: string, body: Record<string, unknown>) {
    const release = this.state.releases.find((item) => item.id === releaseId);
    if (!release) throw new NotFoundException("版本不存在");
    const title = text(body.title, 120, false), notes = text(body.notes, 12_000, false);
    const instructions = text(body.instructions ?? release.instructions ?? "", 12_000, false);
    if (release.title === title && release.notes === notes && release.instructions === instructions) return release;
    Object.assign(release, { title, notes, instructions });
    return release;
  }

  /** Withdraw this release's published links and schedule unreferenced installer files for cleanup. */
  deleteRelease(releaseId: string) {
    const release = this.state.releases.find((item) => item.id === releaseId);
    if (!release) throw new NotFoundException("版本不存在");
    this.state.releases = this.state.releases.filter((item) => item.id !== releaseId);
    const removed = [release.url, release.installerUrl];
    const latest = this.publishedInfo();
    if (latest) {
      const targets = release.platform === "darwin-universal" ? ["darwin-aarch64", "darwin-x86_64"] : [release.platform];
      for (const target of targets) {
        const artifact = latest.platforms[target];
        if (!artifact) continue;
        const matching = this.publicUrl(release.url) === artifact.url;
        const replaced = release.publishedAt && artifact.version === release.version && !this.state.releases.some((item) => this.publicUrl(item.url) === artifact.url);
        if (!matching && !replaced) continue;
        removed.push(artifact.url, latest.installers?.[target]?.url);
        if (target.startsWith("darwin")) removed.push(latest.installers?.["darwin-universal"]?.url);
        delete latest.platforms[target];
        delete latest.installers?.[target];
        if (target.startsWith("darwin")) delete latest.installers?.["darwin-universal"];
      }
      const remaining = Object.values(latest.platforms).sort((a, b) => (b.pub_date ?? "").localeCompare(a.pub_date ?? ""))[0];
      this.state.latest = remaining ? { ...latest, version: remaining.version!, title: remaining.title, notes: remaining.notes!, pub_date: remaining.pub_date! } : null;
    }
    for (const url of removed) {
      if (!url) continue;
      const path = new URL(this.publicUrl(url)).pathname;
      if (/^\/downloads\/[^/\\]+$/.test(path)) this.obsoleteFiles.push(join(this.downloads, path.slice("/downloads/".length)));
    }
    return { ok: true };
  }

  /** Publish immutable per-platform copy without discarding other platform downloads. */
  publishRelease(releaseId: string) {
    const release = this.state.releases.find((item) => item.id === releaseId);
    if (!release) throw new NotFoundException("版本不存在");
    const current = this.publishedInfo();
    const platforms = { ...current?.platforms };
    const installers = { ...current?.installers };
    const targets = release.platform === "darwin-universal" ? ["darwin-aarch64", "darwin-x86_64"] : [release.platform];
    const notes = [release.title, release.notes].filter(Boolean).join("\n\n");
    const instructions = release.instructions || PLATFORM_INSTRUCTIONS[release.platform];
    const previous = platforms[targets[0]];
    const metadata = { url: this.publicUrl(release.url), signature: release.signature, version: release.version, title: release.title, notes, instructions };
    if (previous && isDeepStrictEqual({ ...previous, pub_date: undefined }, { ...metadata, pub_date: undefined }) && (!release.installerUrl || installers[release.platform]?.url === this.publicUrl(release.installerUrl))) return this.updateInfo(targets[0]);
    release.publishedAt = new Date().toISOString();
    for (const platform of targets) platforms[platform] = { ...metadata, pub_date: release.publishedAt };
    if (release.platform.startsWith("darwin")) delete installers["darwin-universal"];
    if (release.installerUrl) installers[release.platform] = { url: this.publicUrl(release.installerUrl) };
    const next = { version: release.version, title: release.title, notes, platforms, installers };
    this.state.latest = { ...next, pub_date: release.publishedAt };
    const referenced = [...this.state.releases.flatMap((item) => [item.url, item.installerUrl]), ...Object.values(platforms).map((item) => item.url), ...Object.values(installers).map((item) => item.url)].filter(Boolean);
    for (const url of [previous?.url, ...(release.platform.startsWith("darwin") ? [current?.installers?.["darwin-universal"]?.url] : [])]) {
      if (url && !referenced.some((item) => this.publicUrl(item!) === this.publicUrl(url))) this.obsoleteFiles.push(join(this.downloads, new URL(url, "https://twogether.dacongya.cn").pathname.slice("/downloads/".length)));
    }
    return this.updateInfo(targets[0]);
  }

  /** Save installation instructions independently of program release versions. */
  putInstructions(body: Record<string, unknown>) {
    this.state.instructions = text(body.instructions, 12_000, false);
    return this.state.instructions;
  }
}
