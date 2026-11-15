import { BadRequestException, Injectable, OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import type { AdminAccount } from "@prisma/client";
import { scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PrismaService } from "../common/prisma/prisma.service";

@Injectable()
export class AdminAccountService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  /** Import saved credentials once, retaining the existing password hash and salt. */
  async onModuleInit(): Promise<void> {
    if (await this.prisma.adminAccount.findUnique({ where: { id: 1 } })) return;
    const file = resolve(process.env.ADMIN_DATA_DIR || "../../admin-data", "account.json");
    let account: Pick<AdminAccount, "username" | "passwordHash" | "salt">;
    if (existsSync(file)) {
      try {
        account = JSON.parse(readFileSync(file, "utf8"));
        if (typeof account.username !== "string" || !account.username.trim() || account.username.length > 80 || /[\x00-\x1f\x7f]/.test(account.username) || typeof account.passwordHash !== "string" || !/^[a-f0-9]{64}$/.test(account.passwordHash) || typeof account.salt !== "string" || !account.salt.length || account.salt.length > 128) throw new Error();
      } catch {
        throw new ServiceUnavailableException("管理员账号迁移失败，请检查原 account.json；原文件未修改");
      }
    } else {
      const password = process.env.ADMIN_PASSWORD;
      if (!password || password.length < 12) throw new ServiceUnavailableException("请先配置 ADMIN_PASSWORD（至少12位）");
      account = { username: process.env.ADMIN_USERNAME || "admin", salt: "twogether-admin", passwordHash: scryptSync(password, "twogether-admin", 32).toString("hex") };
    }
    await this.prisma.adminAccount.upsert({ where: { id: 1 }, create: { id: 1, ...account }, update: {} });
  }

  /** Always read current credentials so database edits also revoke old sessions. */
  account(): Promise<AdminAccount> {
    return this.prisma.adminAccount.findUniqueOrThrow({ where: { id: 1 } });
  }

  /** Reject a concurrent credential change rather than overwriting a newer password. */
  async replace(previous: AdminAccount, next: Pick<AdminAccount, "username" | "passwordHash" | "salt">): Promise<void> {
    const result = await this.prisma.adminAccount.updateMany({
      where: { id: 1, username: previous.username, passwordHash: previous.passwordHash, salt: previous.salt }, data: next,
    });
    if (result.count !== 1) throw new BadRequestException("管理员账号已变更，请重新登录后操作");
  }
}
