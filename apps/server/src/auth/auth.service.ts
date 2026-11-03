import { HttpStatus, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";
import { ERROR_CODES, type AuthResult, type AuthTokens } from "@twogether/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { BusinessException } from "../common/errors/business.exception";
import { toPublicUser } from "../common/mappers/user.mapper";
import type { RegisterDto } from "./dto/register.dto";
import type { LoginDto } from "./dto/login.dto";

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    const existing = await this.prisma.user.findUnique({
      where: { username: dto.username },
    });
    if (existing) {
      throw new BusinessException(
        ERROR_CODES.USERNAME_TAKEN,
        "Username already taken",
        HttpStatus.CONFLICT,
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.prisma.user.create({
      data: {
        username: dto.username,
        passwordHash,
        nickname: dto.nickname,
      },
    });

    return {
      user: toPublicUser(user),
      tokens: await this.issueTokens(user.id, user.username),
    };
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { username: dto.username },
    });
    if (!user) {
      throw new BusinessException(
        ERROR_CODES.INVALID_CREDENTIALS,
        "Invalid username or password",
        HttpStatus.UNAUTHORIZED,
      );
    }

    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) {
      throw new BusinessException(
        ERROR_CODES.INVALID_CREDENTIALS,
        "Invalid username or password",
        HttpStatus.UNAUTHORIZED,
      );
    }

    return {
      user: toPublicUser(user),
      tokens: await this.issueTokens(user.id, user.username),
    };
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    try {
      const payload = await this.jwt.verifyAsync<{
        sub: string;
        username: string;
        typ: string;
      }>(refreshToken, {
        secret: this.config.getOrThrow<string>("JWT_REFRESH_SECRET"),
      });
      if (payload.typ !== "refresh") {
        throw new Error("invalid typ");
      }
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
      });
      if (!user) {
        throw new Error("user missing");
      }
      return this.issueTokens(user.id, user.username);
    } catch {
      throw new BusinessException(
        ERROR_CODES.INVALID_TOKEN,
        "Invalid refresh token",
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  /** Client discards tokens; no server blacklist in phase 3. */
  logout(): { ok: true } {
    return { ok: true };
  }

  private async issueTokens(userId: string, username: string): Promise<AuthTokens> {
    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(
        { sub: userId, username, typ: "access" },
        {
          secret: this.config.getOrThrow<string>("JWT_ACCESS_SECRET"),
          expiresIn: "15m",
        },
      ),
      this.jwt.signAsync(
        { sub: userId, username, typ: "refresh" },
        {
          secret: this.config.getOrThrow<string>("JWT_REFRESH_SECRET"),
          expiresIn: "7d",
        },
      ),
    ]);
    return { accessToken, refreshToken };
  }
}
