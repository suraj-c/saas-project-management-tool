import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantAwarePrismaService, Tx } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';
import { RealtimeService } from '../realtime/realtime.service';

const entryInclude = {
  task: { select: { id: true, title: true, projectId: true, deletedAt: true, project: { select: { id: true, name: true, ownerMembershipId: true } } } },
} as const;

export function durationBetween(start: Date, end: Date): number {
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
}

/** One running timer per member, enforced in-app and by a partial unique index in the DB. */
@Injectable()
export class TimerService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  async start(ctx: AuthContext, taskId: string, notes?: string) {
    const client = this.db.forTenant(ctx.tenantId);
    const task = await client.task.findFirst({ where: { id: taskId, deletedAt: null }, include: { project: true } });
    if (!task) throw new NotFoundException('Task not found');
    if (task.project.status === 'archived' || task.project.deletedAt) throw new BadRequestException('Project is archived');

    const { entry, stopped } = await this.db.transaction(ctx.tenantId, async (tx) => {
      const stopped = await this.stopRunning(tx, ctx.membershipId);
      const entry = await tx.timeEntry.create({
        data: { tenantId: ctx.tenantId, userMembershipId: ctx.membershipId, taskId, startedAt: new Date(), source: 'timer', notes: notes ?? null },
        include: entryInclude,
      });
      return { entry, stopped };
    });
    await this.realtime.toMember(ctx.tenantId, ctx.membershipId, 'timer.started', { entry, autoStopped: stopped });
    return { entry, autoStopped: stopped };
  }

  async stop(ctx: AuthContext, taskId?: string) {
    const entry = await this.db.transaction(ctx.tenantId, async (tx) => {
      const running = await tx.timeEntry.findFirst({
        where: { userMembershipId: ctx.membershipId, stoppedAt: null, ...(taskId ? { taskId } : {}) },
      });
      if (!running) throw new NotFoundException('No running timer' + (taskId ? ' for this task' : ''));
      const now = new Date();
      return tx.timeEntry.update({
        where: { id: running.id },
        data: { stoppedAt: now, durationSeconds: durationBetween(running.startedAt, now) },
        include: entryInclude,
      });
    });
    await this.realtime.toMember(ctx.tenantId, ctx.membershipId, 'timer.stopped', { entry });
    return entry;
  }

  active(ctx: AuthContext) {
    return this.db.forTenant(ctx.tenantId).timeEntry.findFirst({
      where: { userMembershipId: ctx.membershipId, stoppedAt: null },
      include: entryInclude,
    });
  }

  private async stopRunning(tx: Tx, membershipId: string) {
    const running = await tx.timeEntry.findFirst({ where: { userMembershipId: membershipId, stoppedAt: null } });
    if (!running) return null;
    const now = new Date();
    return tx.timeEntry.update({
      where: { id: running.id },
      data: { stoppedAt: now, durationSeconds: durationBetween(running.startedAt, now) },
    });
  }
}
