import { Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody } from '../common/pipes/zod-validation.pipe';
import { CommentService } from './comment.service';

const createSchema = z.object({ content: z.string().trim().min(1).max(10000) });

@Controller('tasks/:taskId/comments')
export class CommentController {
  constructor(private readonly comments: CommentService) {}

  @Roles('member')
  @Post()
  create(@CurrentUser() ctx: AuthContext, @UuidParam('taskId') taskId: string, @ZodBody(createSchema) body: z.infer<typeof createSchema>) {
    return this.comments.create(ctx, taskId, body.content);
  }

  @Get()
  list(@CurrentUser() ctx: AuthContext, @UuidParam('taskId') taskId: string) {
    return this.comments.list(ctx, taskId);
  }
}
