import { Controller, Delete, Get, Patch } from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/pipes/zod-validation.pipe';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { UserService } from './user.service';
import { ErasureService } from './erasure/erasure.service';

const prefsSchema = z.object({ email: z.boolean().optional(), inApp: z.boolean().optional() });

@Controller('users/me')
export class PreferencesController {
  constructor(
    private readonly users: UserService,
    private readonly erasure: ErasureService,
  ) {}

  @Get('preferences')
  get(@CurrentUser() ctx: AuthContext) {
    return this.users.getPreferences(ctx);
  }

  @Patch('preferences')
  update(@CurrentUser() ctx: AuthContext, @ZodBody(prefsSchema) body: z.infer<typeof prefsSchema>) {
    return this.users.updatePreferences(ctx, body);
  }

  /** Right to erasure: anonymises the calling user's personal data. */
  @Delete()
  erase(@CurrentUser() ctx: AuthContext) {
    return this.erasure.eraseSelf(ctx);
  }
}
