import { BadRequestException, Body, Controller, Delete, Get, Header, Param, Post, Put, Query, Req, Res, Sse, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from "@nestjs/common";
import type { MessageEvent } from "@nestjs/common";
import { concatMap, defer, interval, map, merge, share, type Observable } from "rxjs";
import { FileFieldsInterceptor, FileInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import { diskStorage } from "multer";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AdminGuard } from "./admin-auth";
import { ContentService } from "./content.service";
import { DesktopUsersService } from "../users/desktop-users.service";

const uploads = join(tmpdir(), "twogether-uploads");
mkdirSync(uploads, { recursive: true });
const storage = diskStorage({ destination: uploads, filename: (_req, _file, callback) => callback(null, randomUUID()) });

@Controller("admin")
@UseGuards(AdminGuard)
export class AdminController {
  constructor(private readonly content: ContentService) {}

  /** Load editable content and release history. */
  @Get("state") async state() { return { data: await this.content.snapshot() }; }

  /** Preview draft resources using the administrator session rather than public static files. */
  @Get("files/:filename")
  async resource(@Param("filename") filename: string, @Res() res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    res.sendFile(await this.content.resource(filename, null, true));
  }

  /** Save draft order without reserving an otherwise valid character identifier. */
  @Put("character-order") async reorderCharacters(@Body() body: Record<string, unknown>) { return { data: await this.content.reorderCharacters(body) }; }

  /** Save one character's metadata. */
  @Put("characters/:id") async character(@Param("id") id: string, @Body() body: Record<string, unknown>) { return { data: await this.content.putCharacter(id, body) }; }

  /** Remove a character from the editable list. */
  @Delete("characters/:id") async deleteCharacter(@Param("id") id: string) { await this.content.deleteCharacter(id); return { data: { ok: true } }; }

  /** Upload or replace one action's frame archive. */
  @Post("characters/:id/actions/:action/upload")
  @UseInterceptors(FileInterceptor("file", { storage, limits: { fileSize: 256 * 1024 * 1024, fields: 8, fieldSize: 16_384, files: 1 } }))
  async uploadAction(@Param("id") id: string, @Param("action") action: string, @Body() body: Record<string, unknown>, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("请选择 PNG 帧序列 ZIP");
    try { return { data: await this.content.uploadAction(id, action, body, file.path) }; }
    finally { rmSync(file.path, { force: true }); }
  }

  /** Save an existing action's playback settings. */
  @Put("characters/:id/actions/:action") async action(@Param("id") id: string, @Param("action") action: string, @Body() body: Record<string, unknown>) { return { data: await this.content.putAction(id, action, body) }; }

  /** Remove an action from the editable list. */
  @Delete("characters/:id/actions/:action") async deleteAction(@Param("id") id: string, @Param("action") action: string) { await this.content.deleteAction(id, action); return { data: { ok: true } }; }

  /** Publish the edited character catalog. */
  @Post("publish") async publish() { return { data: await this.content.publish() }; }

  /** Save common share quotes under the administrator session. */
  @Put("share-quotes") async shareQuotes(@Body() body: Record<string, unknown>) { return { data: await this.content.putShareQuotes(body) }; }

  /** Upload an installer together with its matching updater signature. */
  @Post("releases")
  @UseInterceptors(FileFieldsInterceptor([{ name: "file", maxCount: 1 }, { name: "installer", maxCount: 1 }], { storage, limits: { fileSize: 512 * 1024 * 1024, fields: 8, fieldSize: 16_384, files: 2 } }))
  async uploadRelease(@Body() body: Record<string, unknown>, @UploadedFiles() files?: { file?: Express.Multer.File[]; installer?: Express.Multer.File[] }) {
    const file = files?.file?.[0];
    try {
      if (!file) throw new BadRequestException("请选择安装包或更新包");
      return { data: await this.content.uploadRelease(body, file.path, file.originalname, files?.installer?.[0]) };
    } finally { for (const uploaded of Object.values(files || {}).flat()) rmSync(uploaded.path, { force: true }); }
  }

  /** Save update titles and release notes. */
  @Put("releases/:id") async release(@Param("id") id: string, @Body() body: Record<string, unknown>) { return { data: await this.content.putRelease(id, body) }; }

  /** Delete any release and reclaim files no longer used by drafts or published downloads. */
  @Delete("releases/:id") async deleteRelease(@Param("id") id: string) { return { data: await this.content.deleteRelease(id) }; }

  /** Make an uploaded release available to automatic update checks. */
  @Post("releases/:id/publish") async publishRelease(@Param("id") id: string) { return { data: await this.content.publishRelease(id) }; }

  /** Save public installation instructions. */
  @Put("instructions") async instructions(@Body() body: Record<string, unknown>) { return { data: await this.content.putInstructions(body) }; }

  /** Save holiday greeting copy and server-side push schedule. */
  @Put("holiday-greeting") async holidayGreeting(@Body() body: Record<string, unknown>) { return { data: await this.content.putHolidayGreeting(body) }; }

  /** Publish developer contacts without changing character or installer versions. */
  @Post("developer")
  @UseInterceptors(FileFieldsInterceptor([{ name: "wechatQr", maxCount: 1 }, { name: "qqQr", maxCount: 1 }], { storage, limits: { fileSize: 1024 * 1024, fields: 4, fieldSize: 1024, files: 2 } }))
  async developer(@Body() body: Record<string, unknown>, @UploadedFiles() files?: { wechatQr?: Express.Multer.File[]; qqQr?: Express.Multer.File[] }) {
    try { return { data: await this.content.putDeveloper(body, files) }; }
    finally { for (const file of Object.values(files || {}).flat()) rmSync(file.path, { force: true }); }
  }
}

@Controller("content")
export class PublicContentController {
  constructor(private readonly content: ContentService, private readonly users: DesktopUsersService) {}

  // Filter each committed publication once, then fan out only public character IDs.
  private readonly publicUpdates = this.content.updates.pipe(concatMap(async (data) => {
    if (!data.characterIds.length) return { data };
    const catalog = await this.content.visibleCatalog();
    return { data: { ...data, characterIds: data.characterIds.filter((id) => catalog.characters.some((character) => character.id === id)) } };
  }), share());

  /** Push committed revisions and reconnect snapshots; heartbeats keep the proxy connection open. */
  @Sse("events")
  @Header("X-Accel-Buffering", "no")
  events(): Observable<MessageEvent> {
    return merge(
      defer(async () => ({ data: { revision: `${(await this.content.catalog()).revision}:${randomUUID()}`, characterIds: [] } })),
      this.publicUpdates,
      interval(25_000).pipe(map(() => ({ type: "heartbeat", data: "" }))),
    );
  }

  /** Return the published resource catalog for desktop synchronization. */
  @Get("catalog")
  @Header("Cache-Control", "private, no-store")
  async catalog(@Req() req: Request) { return { data: await this.content.visibleCatalog(await this.users.optional(req)) }; }

  /** Check authorization on every archive or preview request, including old known URLs. */
  @Get("files/:filename")
  async resource(@Param("filename") filename: string, @Req() req: Request, @Res() res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    res.sendFile(await this.content.resource(filename, await this.users.optional(req)));
  }

  /** Return public installer links, notes and installation instructions. */
  @Get("download") async download() { return { data: await this.content.downloadInfo() }; }

  /** Return the same public developer contacts for the website and desktop panel. */
  @Get("developer")
  @Header("Cache-Control", "no-store")
  async developer() { return { data: await this.content.developerInfo() }; }

  /** Return holiday greeting copy and schedule for desktop local greetings. */
  @Get("holiday-greeting")
  @Header("Cache-Control", "no-store")
  async holidayGreeting() { return { data: await this.content.holidayGreeting() }; }

  /** Return a Tauri manifest with this deployment's package URLs, or 204 before a release. */
  @Get("update")
  @Header("Cache-Control", "no-store")
  async update(@Res({ passthrough: true }) res: Response, @Query("platform") platform?: string) {
    const latest = await this.content.updateInfo(platform);
    if (!latest) res.status(204);
    return latest ?? undefined;
  }
}
