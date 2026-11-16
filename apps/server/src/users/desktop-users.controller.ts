import { Body, Controller, Get, Post, Put, Query, Param, Req, UseGuards } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { AdminGuard } from "../admin/admin-auth";
import { ContentService } from "../admin/content.service";
import { DesktopUsersService } from "./desktop-users.service";

@Controller("desktop-user")
export class DesktopUsersController {
  constructor(private readonly users: DesktopUsersService) {}

  /** Automatically register or reconnect the current installation. */
  @Post("session") async session(@Req() req: Request) { return { data: await this.users.session(req) }; }

  /** Save the automatic user's editable nickname. */
  @Put("nickname") async nickname(@Req() req: Request, @Body() body: Record<string, unknown>) { return { data: await this.users.nickname(req, body.nickname) }; }
}

@Controller("admin/users")
@UseGuards(AdminGuard)
export class AdminDesktopUsersController {
  constructor(private readonly users: DesktopUsersService, private readonly content: ContentService) {}

  /** Search users by the code they share with the administrator or their nickname. */
  @Get() async list(@Query("search") search = "") { return { data: await this.users.list(typeof search === "string" ? search : "") }; }

  /** Notify connected desktops after authorization or account state changes commit. */
  @Put(":id") async update(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    const result = await this.users.update(id, body);
    this.content.updates.next({ revision: randomUUID(), characterIds: [] });
    return { data: result };
  }
}
