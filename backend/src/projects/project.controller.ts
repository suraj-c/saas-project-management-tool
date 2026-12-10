import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { ProjectStatus } from '@prisma/client';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody, ZodQuery } from '../common/pipes/zod-validation.pipe';
import { ProjectService } from './project.service';

const createSchema = z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(5000).optional() });
const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(5000).optional(),
  status: z.nativeEnum(ProjectStatus).optional(),
});
const listQuery = z.object({ status: z.nativeEnum(ProjectStatus).optional() });

@Controller('projects')
export class ProjectController {
  constructor(private readonly projects: ProjectService) {}

  @Roles('manager')
  @Post()
  create(@CurrentUser() ctx: AuthContext, @ZodBody(createSchema) body: z.infer<typeof createSchema>) {
    return this.projects.create(ctx, body);
  }

  @Get()
  list(@CurrentUser() ctx: AuthContext, @ZodQuery(listQuery) q: z.infer<typeof listQuery>) {
    return this.projects.list(ctx, q);
  }

  @Get(':id')
  get(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.projects.get(ctx, id);
  }

  @Roles('manager')
  @Patch(':id')
  update(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @ZodBody(updateSchema) body: z.infer<typeof updateSchema>) {
    return this.projects.update(ctx, id, body);
  }

  @Roles('manager')
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.projects.remove(ctx, id);
  }
}
