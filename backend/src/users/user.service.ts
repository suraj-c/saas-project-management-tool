import { Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthContext } from '../common/auth-context';

export const notificationPreferencesShape = { email: true, inApp: true };
export type NotificationPreferences = { email: boolean; inApp: boolean };

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 12);
  }

  verifyPassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  async findOrCreateByEmail(tx: Prisma.TransactionClient, email: string, name?: string) {
    const normalized = email.toLowerCase().trim();
    const existing = await tx.user.findUnique({ where: { email: normalized } });
    if (existing) return existing;
    return tx.user.create({ data: { email: normalized, name: name ?? normalized.split('@')[0] } });
  }

  async getPreferences(ctx: AuthContext): Promise<NotificationPreferences> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { notificationPreferences: true } });
    return { ...notificationPreferencesShape, ...(user.notificationPreferences as Partial<NotificationPreferences>) };
  }

  async updatePreferences(ctx: AuthContext, patch: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
    const current = await this.getPreferences(ctx);
    const next = { ...current, ...patch };
    await this.prisma.user.update({ where: { id: ctx.userId }, data: { notificationPreferences: next } });
    return next;
  }
}
