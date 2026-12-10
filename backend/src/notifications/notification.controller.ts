import { Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { UuidParam, ZodQuery } from '../common/pipes/zod-validation.pipe';
import { NotificationService } from './notification.service';

const listQuery = z.object({
  unreadOnly: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

@Controller('notifications')
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  list(@CurrentUser() ctx: AuthContext, @ZodQuery(listQuery) q: z.infer<typeof listQuery>) {
    return this.notifications.list(ctx, q);
  }

  @Get('unread-count')
  async unread(@CurrentUser() ctx: AuthContext) {
    return { count: await this.notifications.unreadCount(ctx) };
  }

  @Post('read-all')
  readAll(@CurrentUser() ctx: AuthContext) {
    return this.notifications.markAllRead(ctx);
  }

  @Post(':id/read')
  read(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.notifications.markRead(ctx, id);
  }
}
