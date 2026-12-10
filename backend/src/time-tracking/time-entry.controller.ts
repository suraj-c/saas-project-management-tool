import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody, ZodQuery } from '../common/pipes/zod-validation.pipe';
import { TimeEntryService } from './time-entry.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

const createSchema = z.object({
  taskId: z.string().uuid(),
  date: isoDate,
  startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),
  durationSeconds: z.number().int().positive().max(24 * 3600),
  notes: z.string().max(2000).optional(),
});
const updateSchema = z.object({
  durationSeconds: z.number().int().positive().max(24 * 3600).optional(),
  notes: z.string().max(2000).nullable().optional(),
  date: isoDate.optional(),
});
const listQuery = z.object({
  projectId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  membershipId: z.string().uuid().optional(),
  from: z.string().datetime().or(isoDate).optional(),
  to: z.string().datetime().or(isoDate).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().uuid().optional(),
});

@Controller('time-entries')
export class TimeEntryController {
  constructor(private readonly entries: TimeEntryService) {}

  @Roles('member')
  @Post()
  create(@CurrentUser() ctx: AuthContext, @ZodBody(createSchema) body: z.infer<typeof createSchema>) {
    return this.entries.createManual(ctx, body);
  }

  @Get()
  list(@CurrentUser() ctx: AuthContext, @ZodQuery(listQuery) q: z.infer<typeof listQuery>) {
    return this.entries.list(ctx, q);
  }

  @Roles('member')
  @Patch(':id')
  update(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @ZodBody(updateSchema) body: z.infer<typeof updateSchema>) {
    return this.entries.update(ctx, id, body);
  }

  @Roles('member')
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.entries.remove(ctx, id);
  }
}
