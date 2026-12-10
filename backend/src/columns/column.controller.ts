import { Controller, Delete, HttpCode, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody } from '../common/pipes/zod-validation.pipe';
import { ColumnService } from './column.service';

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  wipLimit: z.number().int().positive().nullable().optional(),
  isDone: z.boolean().optional(),
  position: z.number().int().min(0).optional(),
});
const updateSchema = createSchema.partial();

@Controller()
export class ColumnController {
  constructor(private readonly columns: ColumnService) {}

  @Roles('manager')
  @Post('boards/:boardId/columns')
  create(@CurrentUser() ctx: AuthContext, @UuidParam('boardId') boardId: string, @ZodBody(createSchema) body: z.infer<typeof createSchema>) {
    return this.columns.create(ctx, boardId, body);
  }

  @Roles('manager')
  @Patch('columns/:id')
  update(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @ZodBody(updateSchema) body: z.infer<typeof updateSchema>) {
    return this.columns.update(ctx, id, body);
  }

  @Roles('manager')
  @Delete('columns/:id')
  @HttpCode(204)
  remove(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @Query('reassignToColumnId') reassignToColumnId?: string) {
    return this.columns.remove(ctx, id, reassignToColumnId || undefined);
  }
}
