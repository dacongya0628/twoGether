import { Body, Controller, Delete, Get, Header, Post, Put, Query, Param, Req, Sse, UseGuards, type MessageEvent } from "@nestjs/common";
import { concatMap, interval, merge, of, type Observable } from "rxjs";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { AdminGuard } from "../admin/admin-auth";
import { ContentService } from "../admin/content.service";
import { DesktopUsersService } from "./desktop-users.service";
import { CharacterAccessService } from "./character-access.service";

@Controller("desktop-user")
export class DesktopUsersController {
  constructor(private readonly users: DesktopUsersService, private readonly access: CharacterAccessService) {}

  /** Automatically register or reconnect the current installation. */
  @Post("session") async session(@Req() req: Request) { return { data: await this.users.session(req) }; }

  /** Save the automatic user's editable nickname. */
  @Put("nickname") async nickname(@Req() req: Request, @Body() body: Record<string, unknown>) { return { data: await this.users.nickname(req, body.nickname) }; }

  /** Heartbeat with cumulative usage stats, app version, and OS for the admin user list. */
  @Post("presence") async presence(@Req() req: Request, @Body() body: Record<string, unknown>) { return { data: await this.users.presence(req, body ?? {}) }; }

  /** Load private unread review results after a push or reconnect. */
  @Get("application-results")
  @Header("Cache-Control", "private, no-store")
  async results(@Req() req: Request) { return { data: await this.access.results(req) }; }

  /** Persist explicit acknowledgement against the exact review shown to the user. */
  @Put("application-results/:id/read")
  async readResult(@Req() req: Request, @Param("id") id: string, @Body() body: Record<string, unknown>) { return { data: await this.access.readResult(req, id, body.reviewedAt) }; }

  /** List safe discovery metadata separately from the downloadable character catalog. */
  @Get("characters")
  @Header("Cache-Control", "private, no-store")
  async characters(@Req() req: Request) { return { data: await this.access.discover(req) }; }

  /** Preview the label of an invited character without granting its artwork. */
  @Post("invitation") async invitation(@Req() req: Request, @Body() body: Record<string, unknown>) { return { data: await this.access.resolveInvite(req, body.code) }; }

  /** Apply under the installation identity without asking the user to copy a code. */
  @Post("characters/:id/apply") async apply(@Req() req: Request, @Param("id") id: string, @Body() body: Record<string, unknown>) { return { data: await this.access.apply(req, id, body) }; }
}

@Controller("admin/users")
@UseGuards(AdminGuard)
export class AdminDesktopUsersController {
  constructor(private readonly users: DesktopUsersService, private readonly content: ContentService, private readonly access: CharacterAccessService, private readonly guard: AdminGuard) {}

  /** Push committed queue changes and a reconnect snapshot; heartbeats never query applications. */
  @Sse("applications/events")
  @Header("X-Accel-Buffering", "no")
  @Header("Cache-Control", "private, no-store")
  applicationEvents(@Req() req: Request): Observable<MessageEvent> {
    return merge(
      merge(of(null), this.access.applicationUpdates).pipe(concatMap(async () => {
        await this.guard.authorize(req);
        return { type: "applications", data: await this.access.applicationSummary() };
      })),
      interval(25_000).pipe(concatMap(async () => {
        await this.guard.authorize(req);
        return { type: "heartbeat", data: "" };
      })),
    );
  }

  /** List authorization requests with safe user profile fields. */
  @Get("applications") async applications(@Query("status") status = "pending", @Query("search") search = "") {
    return { data: await this.access.applications(typeof status === "string" ? status : "pending", typeof search === "string" ? search : "") };
  }

  /** Push the existing content refresh event after committing an approval or rejection. */
  @Put("applications/:id") async review(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    const result = await this.access.review(id, body);
    this.content.updates.next({ revision: randomUUID(), characterIds: [] });
    return { data: result };
  }

  /** Generate a fresh invitation; previous invitation strings immediately stop working. */
  @Post("invitations/:id") async invitation(@Param("id") id: string) { return { data: await this.access.invitation(id) }; }

  /** Close future invited applications without revoking existing grants or pending requests. */
  @Delete("invitations/:id") async revokeInvitation(@Param("id") id: string) { return { data: await this.access.invitation(id, true) }; }

  /** Search users by the code they share with the administrator or their nickname. */
  @Get() async list(@Query("search") search = "") { return { data: await this.users.list(typeof search === "string" ? search : "") }; }

  /** Notify connected desktops after authorization or account state changes commit. */
  @Put(":id") async update(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    const result = await this.users.update(id, body);
    this.content.updates.next({ revision: randomUUID(), characterIds: [] });
    return { data: result };
  }

  /** Clear a private administrator note without changing desktop authorization. */
  @Delete(":id/note") async clearAdminNote(@Param("id") id: string) { return { data: await this.users.clearAdminNote(id) }; }

  /** Remove an automatic desktop identity; the device can register again on next connect. */
  @Delete(":id") async remove(@Param("id") id: string) {
    const result = await this.users.remove(id);
    this.content.updates.next({ revision: randomUUID(), characterIds: [] });
    return { data: result };
  }
}
