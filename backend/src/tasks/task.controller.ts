import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { TaskPriority } from '@prisma/client';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody, ZodQuery } from '../common/pipes/zod-validation.pipe';
import { TaskService } from './task.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(20000).optional(),
  columnId: z.string().uuid().optional(),
  boardId: z.string().uuid().optional(),
  assigneeMembershipId: z.string().uuid().nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
});

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(20000).optional(),
  assigneeMembershipId: z.string().uuid().nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  columnId: z.string().uuid().optional(),
  afterTaskId: z.string().uuid().nullable().optional(),
});

const listQuery = z.object({
  columnId: z.string().uuid().optional(),
  assigneeMembershipId: z.string().uuid().optional(),
  includeDeleted: z.coerce.boolean().optional(),
});

@Controller()
export class TaskController {
  constructor(private readonly tasks: TaskService) {}

  @Roles('member')
  @Post('projects/:projectId/tasks')
  create(@CurrentUser() ctx: AuthContext, @UuidParam('projectId') projectId: string, @ZodBody(createTaskSchema) body: z.infer<typeof createTaskSchema>) {
    return this.tasks.create(ctx, projectId, body);
  }

  @Get('projects/:projectId/tasks')
  list(@CurrentUser() ctx: AuthContext, @UuidParam('projectId') projectId: string, @ZodQuery(listQuery) q: z.infer<typeof listQuery>) {
    return this.tasks.list(ctx, projectId, q);
  }

  @Get('tasks/:id')
  get(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.tasks.get(ctx, id);
  }

  @Roles('member')
  @Patch('tasks/:id')
  update(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @ZodBody(updateTaskSchema) body: z.infer<typeof updateTaskSchema>) {
    return this.tasks.update(ctx, id, body);
  }

  @Roles('member')
  @Delete('tasks/:id')
  @HttpCode(204)
  remove(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.tasks.remove(ctx, id);
  }
}
