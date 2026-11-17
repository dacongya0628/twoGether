import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Injectable, Post, Put, Req, UnauthorizedException, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import type { AdminAccount } from "@prisma/client";
import { AdminAccountService } from "./admin-account.service";

/** Invalidate existing administrator tokens whenever the account changes. */
function adminSecret(account: AdminAccount): string {
  const secret = process.env.ADMIN_JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new ServiceUnavailableException("请先配置 ADMIN_JWT_SECRET（至少32位）");
  }
  return createHash("sha256").update(JSON.stringify([secret, account.username, account.passwordHash])).digest("hex");
}

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly accounts: AdminAccountService) {}

  /** Require a short-lived administrator token on every management request. */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    return this.authorize(context.switchToHttp().getRequest<Request>());
  }

  /** Reuse current account and expiry checks before private stream deliveries. */
  async authorize(req: Request): Promise<boolean> {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const secret = adminSecret(await this.accounts.account());
    try {
      if (!token || this.jwt.verify(token, { secret, algorithms: ["HS256"] }).scope !== "admin") throw new Error();
      return true;
    } catch {
      throw new UnauthorizedException("管理员登录已过期，请重新登录");
    }
  }
}

@Controller("admin")
export class AdminAuthController {
  private readonly attempts = new Map<string, { count: number; until: number }>();
  constructor(private readonly jwt: JwtService, private readonly accounts: AdminAccountService) {}

  /** Rate-limit password attempts and issue an administrator-only token. */
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: Record<string, unknown>, @Req() req: Request) {
    const account = await this.accounts.account();
    const secret = adminSecret(account);
    this.checkPassword(body.password, req, account, body.username === account.username);
    return { data: { token: this.jwt.sign({ scope: "admin" }, { secret, expiresIn: "8h", algorithm: "HS256" }) } };
  }

  /** Return only the editable account name, without password metadata. */
  @Get("account")
  @UseGuards(AdminGuard)
  async account() {
    return { data: { username: (await this.accounts.account()).username } };
  }

  /** Verify the current password and atomically save replacement database credentials. */
  @Put("account")
  @UseGuards(AdminGuard)
  async updateAccount(@Body() body: Record<string, unknown>, @Req() req: Request) {
    const account = await this.accounts.account();
    this.checkPassword(body.currentPassword, req, account, true, true);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    if (!username || username.length > 80 || /[\x00-\x1f\x7f]/.test(username)) throw new BadRequestException("账号须为1至80个字符，不能包含控制字符");
    const password = body.newPassword ?? "";
    if (typeof password !== "string" || (password && (password.length < 12 || password.length > 1024))) throw new BadRequestException("新密码须为12至1024个字符");
    if ((body.confirmPassword ?? "") !== password) throw new BadRequestException("两次输入的新密码不一致");
    if (username === account.username && !password) throw new BadRequestException("请修改账号或填写新密码");
    const salt = password ? randomBytes(16).toString("hex") : account.salt;
    const passwordHash = password ? scryptSync(password, salt, 32).toString("hex") : account.passwordHash;
    await this.accounts.replace(account, { username, passwordHash, salt });
    return { data: { username } };
  }

  /** Share the login attempt limit with current-password verification. */
  private checkPassword(password: unknown, req: Request, account: AdminAccount, usernameMatches: boolean, editing = false): void {
    const key = req.ip ?? "unknown";
    const now = Date.now();
    for (const [ip, value] of this.attempts) if (value.until < now) this.attempts.delete(ip);
    const attempt = this.attempts.get(key) ?? { count: 0, until: now + 60_000 };
    const Failure = editing ? BadRequestException : UnauthorizedException;
    if (attempt.count >= 5) throw new Failure("尝试过于频繁，请一分钟后再试");
    attempt.count++;
    this.attempts.set(key, attempt);
    const actual = scryptSync(typeof password === "string" ? password.slice(0, 1024) : "", account.salt, 32);
    if (!usernameMatches || typeof password !== "string" || password.length > 1024 || !timingSafeEqual(actual, Buffer.from(account.passwordHash, "hex"))) {
      throw new Failure(editing ? "当前密码错误" : "账号或密码错误");
    }
    this.attempts.delete(key);
  }
}
