import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';

export type ActivityAction =
  | 'task.created'
  | 'task.updated'
  | 'task.moved'
  | 'task.assigned'
  | 'task.deleted'
  | 'comment.created';

/** Records every task mutation (including concurrent edits) so teams can reconcile. */
@Injectable()
export class ActivityService {
  constructor(private readonly db: TenantAwarePrismaService) {}

  record(
    tx: Prisma.TransactionClient,
    ctx: AuthContext,
    taskId: string,
    action: ActivityAction,
    before?: Record<string, unknown> | null,
    after?: Record<string, unknown> | null,
  ) {
    return tx.activity.create({
      data: {
        tenantId: ctx.tenantId,
        taskId,
        actorMembershipId: ctx.membershipId,
        action,
        before: (before ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        after: (after ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      },
    });
  }

  listForTask(ctx: AuthContext, taskId: string, limit = 100) {
    return this.db.forTenant(ctx.tenantId).activity.findMany({
      where: { taskId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
