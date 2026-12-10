import { Controller, Delete, Get, HttpCode, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { CurrentUser, Public } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody } from '../common/pipes/zod-validation.pipe';
import { MembershipService } from './membership.service';

const roleSchema = z.nativeEnum(Role);
export const inviteSchema = z.object({ email: z.string().email(), role: roleSchema });
export const acceptSchema = z.object({
  token: z.string().min(20),
  name: z.string().trim().min(1).max(100).optional(),
  password: z.string().min(10).max(128).optional(),
});
const updateSchema = z.object({ role: roleSchema });

@Controller('memberships')
export class MembershipController {
  constructor(private readonly memberships: MembershipService) {}

  @Get()
  list(@CurrentUser() ctx: AuthContext) {
    return this.memberships.list(ctx);
  }

  @Roles('admin')
  @Post('invite')
  invite(@CurrentUser() ctx: AuthContext, @ZodBody(inviteSchema) body: z.infer<typeof inviteSchema>) {
    return this.memberships.invite(ctx, body);
  }

  @Public()
  @Get('invitation')
  preview(@Query('token') token: string) {
    return this.memberships.preview(token ?? '');
  }

  @Public()
  @Post('accept')
  @HttpCode(200)
  accept(@ZodBody(acceptSchema) body: z.infer<typeof acceptSchema>) {
    return this.memberships.accept(body);
  }

  @Roles('admin')
  @Patch(':id')
  update(@CurrentUser() ctx: AuthContext, @UuidParam() id: string, @ZodBody(updateSchema) body: z.infer<typeof updateSchema>) {
    return this.memberships.updateRole(ctx, id, body.role);
  }

  @Roles('admin')
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.memberships.remove(ctx, id);
  }
}
