import { createHash, randomBytes } from "node:crypto";
import { HttpStatus, Injectable } from "@nestjs/common";
import { BindingStatus, InvitationStatus } from "@prisma/client";
import { ERROR_CODES, type InvitationCreated, type PublicBinding } from "@twogether/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { BusinessException } from "../common/errors/business.exception";

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class BindingsService {
  constructor(private readonly prisma: PrismaService) {}

  async createInvitation(userId: string): Promise<InvitationCreated> {
    await this.assertNotBound(userId);

    const code = this.generateCode();
    const codeHash = this.hashCode(code);
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    // Cancel previous pending invites from this user.
    await this.prisma.coupleInvitation.updateMany({
      where: {
        inviterUserId: userId,
        status: InvitationStatus.pending,
      },
      data: { status: InvitationStatus.cancelled },
    });

    const invitation = await this.prisma.coupleInvitation.create({
      data: {
        inviterUserId: userId,
        codeHash,
        expiresAt,
      },
    });

    return {
      id: invitation.id,
      code,
      expiresAt: invitation.expiresAt.toISOString(),
    };
  }

  async accept(userId: string, code: string): Promise<PublicBinding> {
    await this.assertNotBound(userId);

    const invitation = await this.findUsableInvitation(code);
    if (invitation.inviterUserId === userId) {
      throw new BusinessException(
        ERROR_CODES.CANNOT_BIND_SELF,
        "Cannot accept your own invitation",
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.assertNotBound(invitation.inviterUserId);

    const binding = await this.prisma.$transaction(async (tx) => {
      const stillPending = await tx.coupleInvitation.findFirst({
        where: {
          id: invitation.id,
          status: InvitationStatus.pending,
        },
      });
      if (!stillPending) {
        throw new BusinessException(
          ERROR_CODES.INVALID_INVITATION,
          "Invitation is no longer valid",
          HttpStatus.BAD_REQUEST,
        );
      }

      const created = await tx.coupleBinding.create({
        data: {
          userAId: invitation.inviterUserId,
          userBId: userId,
          status: BindingStatus.active,
        },
      });

      await tx.coupleInvitation.update({
        where: { id: invitation.id },
        data: {
          status: InvitationStatus.accepted,
          usedAt: new Date(),
        },
      });

      return created;
    });

    return this.toPublicBinding(binding, userId);
  }

  async reject(userId: string, code: string): Promise<{ ok: true }> {
    const invitation = await this.findUsableInvitation(code);
    if (invitation.inviterUserId === userId) {
      throw new BusinessException(
        ERROR_CODES.CANNOT_BIND_SELF,
        "Cannot reject your own invitation",
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.prisma.coupleInvitation.update({
      where: { id: invitation.id },
      data: {
        status: InvitationStatus.rejected,
        usedAt: new Date(),
      },
    });
    return { ok: true };
  }

  async current(userId: string): Promise<PublicBinding> {
    const binding = await this.findActiveBinding(userId);
    if (!binding) {
      throw new BusinessException(
        ERROR_CODES.NOT_BOUND,
        "No active partner binding",
        HttpStatus.NOT_FOUND,
      );
    }
    return this.toPublicBinding(binding, userId);
  }

  async unbind(userId: string): Promise<{ ok: true }> {
    const binding = await this.findActiveBinding(userId);
    if (!binding) {
      throw new BusinessException(
        ERROR_CODES.NOT_BOUND,
        "No active partner binding",
        HttpStatus.NOT_FOUND,
      );
    }

    await this.prisma.coupleBinding.update({
      where: { id: binding.id },
      data: {
        status: BindingStatus.ended,
        endedAt: new Date(),
      },
    });
    return { ok: true };
  }

  private async findUsableInvitation(code: string) {
    const codeHash = this.hashCode(code);
    const invitation = await this.prisma.coupleInvitation.findUnique({
      where: { codeHash },
    });
    if (!invitation || invitation.status !== InvitationStatus.pending) {
      throw new BusinessException(
        ERROR_CODES.INVALID_INVITATION,
        "Invitation not found or already used",
        HttpStatus.BAD_REQUEST,
      );
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      await this.prisma.coupleInvitation.update({
        where: { id: invitation.id },
        data: { status: InvitationStatus.expired },
      });
      throw new BusinessException(
        ERROR_CODES.INVITATION_EXPIRED,
        "Invitation has expired",
        HttpStatus.BAD_REQUEST,
      );
    }
    return invitation;
  }

  private async assertNotBound(userId: string) {
    const existing = await this.findActiveBinding(userId);
    if (existing) {
      throw new BusinessException(
        ERROR_CODES.ALREADY_BOUND,
        "User already has an active binding",
        HttpStatus.CONFLICT,
      );
    }
  }

  private findActiveBinding(userId: string) {
    return this.prisma.coupleBinding.findFirst({
      where: {
        status: BindingStatus.active,
        OR: [{ userAId: userId }, { userBId: userId }],
      },
    });
  }

  private toPublicBinding(
    binding: {
      id: string;
      userAId: string;
      userBId: string;
      status: BindingStatus;
      createdAt: Date;
      updatedAt: Date;
      endedAt: Date | null;
    },
    viewerUserId: string,
  ): PublicBinding {
    return {
      id: binding.id,
      userAId: binding.userAId,
      userBId: binding.userBId,
      partnerUserId:
        binding.userAId === viewerUserId ? binding.userBId : binding.userAId,
      status: binding.status,
      createdAt: binding.createdAt.toISOString(),
      updatedAt: binding.updatedAt.toISOString(),
      endedAt: binding.endedAt ? binding.endedAt.toISOString() : null,
    };
  }

  private generateCode(): string {
    return randomBytes(4).toString("hex").toUpperCase();
  }

  private hashCode(code: string): string {
    return createHash("sha256").update(code.trim().toUpperCase()).digest("hex");
  }
}
