import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Injectable, Post, Put, Req, UnauthorizedException, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Request } from "express";

/** Keep saved credentials inside the existing private management volume. */
function accountPath(): string {
  return resolve(process.env.ADMIN_DATA_DIR || "../../admin-data", "account.json");
}

/** Use environment credentials only until the administrator saves an account. */
function adminAccount(): { username: string; passwordHash: string; salt: string } {
  if (existsSync(accountPath())) {
    try {
      const account = JSON.parse(readFileSync(accountPath(), "utf8"));
      if (typeof account.username !== "string" || !account.username.trim() || account.username.length > 80 || /[\x00-\x1f\x7f]/.test(account.username) || typeof account.passwordHash !== "string" || !/^[a-f0-9]{64}$/.test(account.passwordHash) || typeof account.salt !== "string" || !account.salt.length || account.salt.length > 128) throw new Error();
      return { username: account.username, passwordHash: account.passwordHash, salt: account.salt };
    } catch {
      throw new ServiceUnavailableException("管理员账号配置读取失败，请检查管理数据卷");
    }
  }
  const password = process.env.ADMIN_PASSWORD;
  if (!password || password.length < 12) throw new ServiceUnavailableException("请先配置 ADMIN_PASSWORD（至少12位）");
  return { username: process.env.ADMIN_USERNAME || "admin", salt: "twogether-admin", passwordHash: scryptSync(password, "twogether-admin", 32).toString("hex") };
}

/** Invalidate existing administrator tokens whenever the account changes. */
function adminSecret(account = adminAccount()): string {
  const secret = process.env.ADMIN_JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new ServiceUnavailableException("请先配置 ADMIN_JWT_SECRET（至少32位）");
  }
  return createHash("sha256").update(JSON.stringify([secret, account.username, account.passwordHash])).digest("hex");
}

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  /** Require a short-lived administrator token on every management request. */
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const secret = adminSecret();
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
  constructor(private readonly jwt: JwtService) {}

  /** Rate-limit password attempts and issue an administrator-only token. */
  @Post("login")
  @HttpCode(200)
  login(@Body() body: Record<string, unknown>, @Req() req: Request) {
    const account = adminAccount();
    const secret = adminSecret(account);
    this.checkPassword(body.password, req, account, body.username === account.username);
    return { data: { token: this.jwt.sign({ scope: "admin" }, { secret, expiresIn: "8h", algorithm: "HS256" }) } };
  }

  /** Return only the editable account name, without password metadata. */
  @Get("account")
  @UseGuards(AdminGuard)
  account() {
    return { data: { username: adminAccount().username } };
  }

  /** Verify the current password and atomically persist replacement credentials. */
  @Put("account")
  @UseGuards(AdminGuard)
  updateAccount(@Body() body: Record<string, unknown>, @Req() req: Request) {
    const account = adminAccount();
    this.checkPassword(body.currentPassword, req, account, true, true);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    if (!username || username.length > 80 || /[\x00-\x1f\x7f]/.test(username)) throw new BadRequestException("账号须为1至80个字符，不能包含控制字符");
    const password = body.newPassword ?? "";
    if (typeof password !== "string" || (password && (password.length < 12 || password.length > 1024))) throw new BadRequestException("新密码须为12至1024个字符");
    if ((body.confirmPassword ?? "") !== password) throw new BadRequestException("两次输入的新密码不一致");
    if (username === account.username && !password) throw new BadRequestException("请修改账号或填写新密码");
    const salt = password ? randomBytes(16).toString("hex") : account.salt;
    const passwordHash = password ? scryptSync(password, salt, 32).toString("hex") : account.passwordHash;
    const file = accountPath();
    const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(temporary, JSON.stringify({ username, passwordHash, salt }), { mode: 0o600, flag: "wx" });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
    return { data: { username } };
  }

  /** Share the login attempt limit with current-password verification. */
  private checkPassword(password: unknown, req: Request, account: ReturnType<typeof adminAccount>, usernameMatches: boolean, editing = false): void {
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
