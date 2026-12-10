import { Body, Controller, Get, HttpCode, Inject, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodBody } from '../common/pipes/zod-validation.pipe';
import { CurrentUser, Public } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { AuthService } from './auth.service';
import { OidcStrategy } from './strategies/oidc.strategy';
import { ENV, Env } from '../config/env';
import { MembershipService } from '../memberships/membership.service';

const password = z.string().min(10, 'Password must be at least 10 characters').max(128);

export const signupSchema = z.object({
  organizationName: z.string().trim().min(2).max(100),
  name: z.string().trim().min(1).max(100),
  email: z.string().email().max(254),
  password,
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  tenantId: z.string().uuid().optional(),
});

const refreshSchema = z.object({ refreshToken: z.string().min(20) });
const logoutSchema = z.object({ refreshToken: z.string().optional() });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly oidc: OidcStrategy,
    private readonly memberships: MembershipService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post('signup')
  signup(@ZodBody(signupSchema) body: z.infer<typeof signupSchema>) {
    return this.auth.signup(body);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@ZodBody(loginSchema) body: z.infer<typeof loginSchema>) {
    return this.auth.login(body);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(@ZodBody(refreshSchema) body: z.infer<typeof refreshSchema>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Body() body: unknown, @CurrentUser() ctx?: AuthContext) {
    const parsed = logoutSchema.safeParse(body ?? {});
    await this.auth.logout(parsed.success ? parsed.data.refreshToken : undefined, ctx);
  }

  @Get('me')
  me(@CurrentUser() ctx: AuthContext) {
    return this.auth.me(ctx);
  }

  @Public()
  @Get('providers')
  providers() {
    return { google: this.oidc.enabled };
  }

  /** Begins the Google OIDC flow. Optional tenant (for multi-tenant users) or invite token. */
  @Public()
  @Get('google')
  async google(@Query('tenantId') tenantId: string | undefined, @Query('invite') invite: string | undefined, @Res() res: Response) {
    const url = await this.oidc.authorizationUrl({ tenantId: tenantId || undefined, inviteToken: invite || undefined });
    res.redirect(url);
  }

  /** OAuth callback: redirects to the web app with a one-time refresh token in the URL fragment. */
  @Public()
  @Get('google/callback')
  async googleCallback(@Query() query: Record<string, string>, @Res() res: Response) {
    const { user, tenantId, inviteToken } = await this.oidc.handleCallback(query);
    if (inviteToken) {
      await this.memberships.acceptForUser(inviteToken, user);
    }
    const result = await this.auth.loginForUser(user, tenantId);
    const web = this.env.PUBLIC_WEB_URL.replace(/\/$/, '');
    if (result.status === 'select_tenant') {
      const tenants = encodeURIComponent(JSON.stringify(result.tenants));
      return res.redirect(`${web}/sign-in#oauth=select_tenant&email=${encodeURIComponent(user.email)}&tenants=${tenants}`);
    }
    return res.redirect(`${web}/oauth/callback#refreshToken=${encodeURIComponent(result.tokens.refreshToken)}`);
  }
}
