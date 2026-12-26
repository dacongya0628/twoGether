import { Injectable, Logger, NotFoundException, OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Subject } from "rxjs";
import { ContentRepository, type ContentReadScope } from "./content.repository";
import { ContentState, DEFAULT_INSTRUCTIONS } from "./content-state";
import type { AdminState, ContentCatalog } from "./content.types";

type Viewer = { enabled: boolean; grants: { characterId: string }[] } | null;

@Injectable()
export class ContentService implements OnModuleInit {
  readonly updates = new Subject<{ revision: string; characterIds: string[] }>();
  readonly downloads = resolve(process.env.DOWNLOADS_DIR || "../say/downloads");
  private readonly logger = new Logger(ContentService.name);

  constructor(private readonly repository: ContentRepository) {}

  /** Finish the one-time legacy import before accepting any HTTP requests. */
  async onModuleInit(): Promise<void> {
    mkdirSync(join(this.downloads, "content"), { recursive: true });
    const imported = await this.repository.initialize(() => this.legacyState());
    if (imported) this.logger.log("Imported legacy content into MySQL; original management files have been preserved");
    await this.cleanupResources();
  }

  /** Read old files only for an uninitialized database; keep the originals untouched. */
  private legacyState(): AdminState {
    const statePath = resolve(process.env.ADMIN_DATA_DIR || "../../admin-data", "state.json");
    const seedPath = resolve(process.env.CONTENT_SEED_PATH || "../../deploy/content-seed/catalog.json");
    const manifestPath = join(this.downloads, "latest.json");
    const seed: ContentCatalog = existsSync(seedPath) ? JSON.parse(readFileSync(seedPath, "utf8")) : { revision: "builtin", characters: [] };
    const state: AdminState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {
      characters: structuredClone(seed.characters), catalog: seed, releases: [], instructions: DEFAULT_INSTRUCTIONS,
      developer: { name: "TwoGether 开发者", email: "605756936@qq.com", wechatQr: "", qqQr: "" }, latest: null,
    };
    if (existsSync(manifestPath)) state.latest = JSON.parse(readFileSync(manifestPath, "utf8"));
    new ContentState(state).prepareLegacy();
    return state;
  }

  /** Execute validation against fresh database rows and notify clients only after commit. */
  private async run<T>(write: boolean, operation: (content: ContentState) => T | Promise<T>, scope: ContentReadScope = "all"): Promise<T> {
    const files: string[] = [];
    let update: { revision: string; characterIds: string[] } | undefined;
    let manifest: AdminState["latest"] | undefined;
    const work = async (state: AdminState) => {
      if (!write) return operation(new ContentState(state));
      const previous = structuredClone(state.catalog);
      const latest = structuredClone(state.latest);
      const content = new ContentState(state);
      const result = await operation(content);
      if (write) {
        files.push(...content.obsoleteFiles);
        if (!isDeepStrictEqual(latest, state.latest)) manifest = content.updateInfo();
        if (previous.revision !== state.catalog.revision) {
          const characterIds = [...new Set([...previous.characters, ...state.catalog.characters].map((item) => item.id))]
            .filter((id) => !isDeepStrictEqual(previous.characters.find((item) => item.id === id), state.catalog.characters.find((item) => item.id === id)));
          update = { revision: state.catalog.revision, characterIds };
        }
      }
      return result;
    };
    const result = await (write ? this.repository.mutate(work) : this.repository.read(work, scope));
    if (update) this.updates.next(update);
    // This compatibility export is derived output; the update API always reads MySQL.
    if (manifest !== undefined) {
      const file = join(this.downloads, "latest.json"), temporary = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(manifest, null, 2));
        renameSync(temporary, file);
      } catch {
        this.logger.warn("Could not export latest.json; committed update remains available through the API");
      } finally { rmSync(temporary, { force: true }); }
    }
    if (write) await this.cleanupResources(files);
    return result;
  }

  /** Recheck committed references under the upload lock before removing orphaned resources and installers. */
  private async cleanupResources(obsolete: string[] = []): Promise<void> {
    try {
      await this.repository.mutate((state) => {
        const referenced = new Set([...state.characters, ...state.catalog.characters]
          .flatMap((character) => character.actions.flatMap((action) => [action.url, action.preview])));
        for (const file of readdirSync(join(this.downloads, "content"), { withFileTypes: true })) {
          if (!file.isFile() || !/^[a-f0-9]{64}\.(zip|png)$/.test(file.name) || referenced.has(`/downloads/content/${file.name}`)) continue;
          try { rmSync(join(this.downloads, "content", file.name), { force: true }); }
          catch { this.logger.warn(`Could not remove unused character resource: ${file.name}`); }
        }
        const installers = new Set([...state.releases.flatMap((item) => [item.url, item.installerUrl]),
          ...Object.values(state.latest?.platforms ?? {}).map((item) => item.url),
          ...Object.values(state.latest?.installers ?? {}).map((item) => item.url)]
          .filter((url): url is string => !!url).map((url) => new URL(url, "https://twogether.dacongya.cn").pathname));
        for (const path of obsolete) {
          const file = path.slice(this.downloads.length + 1);
          if (resolve(this.downloads, file) !== path || /[/\\]/.test(file) || installers.has(`/downloads/${file}`)) continue;
          try { rmSync(path, { force: true }); }
          catch { this.logger.warn(`Could not remove unused installer: ${file}`); }
        }
        for (const file of readdirSync(this.downloads, { withFileTypes: true })) {
          if (!file.isFile() || !/^TwoGether_[^/\\]+\.(exe|dmg|app\.tar\.gz|AppImage\.tar\.gz)(\.sig)?$/.test(file.name) || installers.has(`/downloads/${file.name.replace(/\.sig$/, "")}`)) continue;
          try { rmSync(join(this.downloads, file.name), { force: true }); }
          catch { this.logger.warn(`Could not remove unused installer: ${file.name}`); }
        }
      });
    } catch { this.logger.warn("Could not clean unused character resources; cleanup will retry on the next management save or restart"); }
  }

  /** Load management data from MySQL. */
  snapshot() { return this.run(false, (content) => content.snapshot()); }
  /** Load the published catalog from MySQL. */
  catalog() { return this.run(false, (content) => content.catalog(), "published"); }
  /** Filter both metadata and revision by this installation's current grants. */
  async visibleCatalog(user: Viewer = null) {
    const catalog = await this.catalog();
    if (!catalog.characters.some((character) => character.restricted)) return catalog;
    catalog.characters = catalog.characters.filter((character) => !character.restricted || (user?.enabled && user.grants.some((grant) => grant.characterId === character.id)));
    catalog.revision = createHash("sha256").update(JSON.stringify([catalog.revision, catalog.characters.map((character) => character.id)])).digest("hex");
    return catalog;
  }
  /** Authorize immutable archives and previews, including draft files only for administrators. */
  async resource(filename: string, user: Viewer = null, admin = false) {
    if (!/^[a-f0-9]{64}\.(zip|png)$/.test(filename)) throw new NotFoundException("资源不存在");
    const path = `/downloads/content/${filename}`;
    if (!await this.repository.hasResource(path, admin ? "draft" : "published", user?.enabled ? user.grants.map((grant) => grant.characterId) : [])) throw new NotFoundException("资源不存在或未获授权");
    return join(this.downloads, "content", filename);
  }
  /** Load public download details from MySQL. */
  downloadInfo() { return this.run(false, (content) => content.downloadInfo(), "download"); }
  /** Load public developer contacts from MySQL. */
  developerInfo() { return this.run(false, (content) => content.developerInfo(), "developer"); }
  /** Load holiday greeting copy and schedule for desktop local greetings. */
  holidayGreeting() { return this.run(false, (content) => content.holidayGreeting(), "holiday"); }
  /** Save holiday greeting copy and server-side push schedule. */
  putHolidayGreeting(body: Record<string, unknown>) { return this.run(true, (content) => content.putHolidayGreeting(body)); }
  /** Load updater metadata from MySQL. */
  updateInfo(platform?: string) { return this.run(false, (content) => content.updateInfo(platform), "download"); }
  /** Save developer contacts and their uploaded image paths. */
  putDeveloper(body: Record<string, unknown>, files: Partial<Record<"wechatQr" | "qqQr", Express.Multer.File[]>> = {}) {
    return this.run(true, (content) => content.putDeveloper(body, files));
  }
  /** Save one draft character. */
  putCharacter(id: string, body: Record<string, unknown>) { return this.run(true, (content) => content.putCharacter(id, body)); }
  /** Persist draft order using the existing sortOrder columns. */
  reorderCharacters(body: Record<string, unknown>) { return this.run(true, (content) => content.reorderCharacters(body)); }
  /** Save common share quotes for the next content publication. */
  putShareQuotes(body: Record<string, unknown>) { return this.run(true, (content) => content.putShareQuotes(body)); }
  /** Remove one draft character. */
  deleteCharacter(id: string) { return this.run(true, (content) => content.deleteCharacter(id)); }
  /** Save validated animation metadata and resource paths. */
  uploadAction(id: string, action: string, body: Record<string, unknown>, path: string) {
    return this.run(true, (content) => content.processUpload("uploadAction", [id, action, body, path]));
  }
  /** Save one draft action's playback metadata. */
  putAction(id: string, action: string, body: Record<string, unknown>) { return this.run(true, (content) => content.putAction(id, action, body)); }
  /** Remove one draft action. */
  deleteAction(id: string, action: string) { return this.run(true, (content) => content.deleteAction(id, action)); }
  /** Commit the catalog before pushing its new revision. */
  publish() { return this.run(true, (content) => content.publish()); }
  /** Save or replace a signed desktop release. */
  uploadRelease(body: Record<string, unknown>, path: string, name: string, installer?: { path: string; originalname: string }) {
    return this.run(true, (content) => content.processUpload("uploadRelease", [body, path, name, installer]));
  }
  /** Save release descriptions. */
  putRelease(id: string, body: Record<string, unknown>) { return this.run(true, (content) => content.putRelease(id, body)); }
  /** Remove a release and withdraw its current platform links before reclaiming unused files. */
  deleteRelease(id: string) { return this.run(true, (content) => content.deleteRelease(id)); }
  /** Commit the latest desktop update and installer links. */
  publishRelease(id: string) { return this.run(true, (content) => content.publishRelease(id)); }
  /** Save public installation instructions. */
  putInstructions(body: Record<string, unknown>) { return this.run(true, (content) => content.putInstructions(body)); }
}
