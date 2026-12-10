import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';

/**
 * Invalidates sessions for a (user, tenant) pair: revokes refresh tokens and
 * stops any running timer for the membership, preserving the partial entry
 * for managerial review (spec edge case).
 */
@Injectable()
export class SessionRevocationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly db: TenantAwarePrismaService,
  ) {}

  async revokeForMembership(userId: string, tenantId: string, membershipId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, tenantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const now = new Date();
    await this.db.transaction(tenantId, async (tx) => {
      const running = await tx.timeEntry.findMany({
        where: { userMembershipId: membershipId, stoppedAt: null },
      });
      for (const entry of running) {
        await tx.timeEntry.update({
          where: { id: entry.id },
          data: {
            stoppedAt: now,
            durationSeconds: Math.max(0, Math.round((now.getTime() - entry.startedAt.getTime()) / 1000)),
            notes: [entry.notes, 'Auto-stopped: member removed from workspace'].filter(Boolean).join('\n'),
          },
        });
      }
    });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
