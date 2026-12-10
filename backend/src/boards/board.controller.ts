import { Controller, Get, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody } from '../common/pipes/zod-validation.pipe';
import { BoardService } from './board.service';

const nameSchema = z.object({ name: z.string().trim().min(1).max(120) });

@Controller()
export class BoardController {
  constructor(private readonly boards: BoardService) {}

  @Roles('manager')
  @Post('projects/:projectId/boards')
  create(@CurrentUser() ctx: AuthContext, @UuidParam('projectId') projectId: string, @ZodBody(nameSchema) body: z.infer<typeof nameSchema>) {
    return this.boards.create(ctx, projectId, body);
  }

  @Get('projects/:projectId/boards')
  list(@CurrentUser() ctx: AuthContext, @UuidParam('projectId') projectId: string) {
    return this.boards.listForProject(ctx, projectId);
  }

  @Get('boards/:id')
  get(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.boards.get(ctx, id);
  }

  @Roles('manager')
  @Patch('boards/:id')
  update(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @ZodBody(nameSchema) body: z.infer<typeof nameSchema>) {
    return this.boards.update(ctx, id, body);
  }
}
