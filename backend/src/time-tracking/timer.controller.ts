import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam } from '../common/pipes/zod-validation.pipe';
import { TimerService } from './timer.service';

const startSchema = z.object({ notes: z.string().max(2000).optional() });

@Controller()
export class TimerController {
  constructor(private readonly timer: TimerService) {}

  @Roles('member')
  @Post('tasks/:taskId/timer/start')
  start(@CurrentUser() ctx: AuthContext, @UuidParam('taskId') taskId: string, @Body() body: unknown) {
    const parsed = startSchema.safeParse(body ?? {});
    return this.timer.start(ctx, taskId, parsed.success ? parsed.data.notes : undefined);
  }

  @Roles('member')
  @Post('tasks/:taskId/timer/stop')
  @HttpCode(200)
  stopForTask(@CurrentUser() ctx: AuthContext, @UuidParam('taskId') taskId: string) {
    return this.timer.stop(ctx, taskId);
  }

  @Roles('member')
  @Post('timer/stop')
  @HttpCode(200)
  stop(@CurrentUser() ctx: AuthContext) {
    return this.timer.stop(ctx);
  }

  @Get('timer/active')
  active(@CurrentUser() ctx: AuthContext) {
    return this.timer.active(ctx);
  }
}
