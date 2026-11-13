import { Body, CanActivate, Controller, ExecutionContext, HttpCode, Injectable, Post, Req, UnauthorizedException, ServiceUnavailableException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { createHash, scryptSync, timingSafeEqual } from "node:crypto";
import type { Request } from "express";

/** Keep administrator tokens separate from ordinary user access tokens. */
function adminSecret(): string {
  const password = process.env.ADMIN_PASSWORD;
  const secret = process.env.ADMIN_JWT_SECRET;
  if (!password || password.length < 12 || !secret || secret.length < 32) {
    throw new ServiceUnavailableException("请先配置 ADMIN_PASSWORD（至少12位）和 ADMIN_JWT_SECRET（至少32位）");
  }
  return createHash("sha256").update(`${secret}\0${password}`).digest("hex");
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
    const secret = adminSecret();
    const key = req.ip ?? "unknown";
    const now = Date.now();
    for (const [ip, value] of this.attempts) if (value.until < now) this.attempts.delete(ip);
    const attempt = this.attempts.get(key) ?? { count: 0, until: now + 60_000 };
    if (attempt.count >= 5) throw new UnauthorizedException("尝试过于频繁，请一分钟后再试");
    attempt.count++;
    this.attempts.set(key, attempt);
    const password = typeof body.password === "string" ? body.password : "";
    const expected = scryptSync(process.env.ADMIN_PASSWORD!, "twogether-admin", 32);
    const actual = scryptSync(password.slice(0, 1024), "twogether-admin", 32);
    if (body.username !== (process.env.ADMIN_USERNAME || "admin") || !timingSafeEqual(actual, expected)) {
      throw new UnauthorizedException("账号或密码错误");
    }
    this.attempts.delete(key);
    return { data: { token: this.jwt.sign({ scope: "admin" }, { secret, expiresIn: "8h", algorithm: "HS256" }) } };
  }
}
