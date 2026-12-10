import { BadRequestException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { BaseClient, Issuer, generators } from 'openid-client';
import type Redis from 'ioredis';
import { ENV, Env } from '../../config/env';
import { REDIS } from '../../common/redis/redis.module';
import { PrismaService } from '../../common/prisma/prisma.service';
import { User } from '@prisma/client';

/**
 * OIDC (Google) sign-in using openid-client. The authorization-code flow state
 * and PKCE verifier are kept in Redis for 10 minutes. Email/password sign-in is
 * handled by AuthService directly; this strategy only covers the OAuth provider.
 */
@Injectable()
export class OidcStrategy {
  private readonly logger = new Logger(OidcStrategy.name);
  private client?: BaseClient;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
  ) {}

  get enabled(): boolean {
    return Boolean(this.env.OIDC_CLIENT_ID && this.env.OIDC_CLIENT_SECRET);
  }

  private async getClient(): Promise<BaseClient> {
    if (!this.enabled) throw new ServiceUnavailableException('OAuth sign-in is not configured');
    if (!this.client) {
      const issuer = await Issuer.discover(this.env.OIDC_ISSUER);
      this.client = new issuer.Client({
        client_id: this.env.OIDC_CLIENT_ID,
        client_secret: this.env.OIDC_CLIENT_SECRET,
        redirect_uris: [this.env.OIDC_REDIRECT_URI],
        response_types: ['code'],
      });
    }
    return this.client;
  }

  async authorizationUrl(opts: { tenantId?: string; inviteToken?: string }): Promise<string> {
    const client = await this.getClient();
    const state = generators.state();
    const codeVerifier = generators.codeVerifier();
    await this.redis.set(`oidc:state:${state}`, JSON.stringify({ codeVerifier, ...opts }), 'EX', 600);
    return client.authorizationUrl({
      scope: 'openid email profile',
      state,
      code_challenge: generators.codeChallenge(codeVerifier),
      code_challenge_method: 'S256',
    });
  }

  /** Exchanges the callback for a verified identity and upserts the global user record. */
  async handleCallback(query: Record<string, string>): Promise<{ user: User; tenantId?: string; inviteToken?: string }> {
    const client = await this.getClient();
    const raw = query.state ? await this.redis.getdel(`oidc:state:${query.state}`) : null;
    if (!raw) throw new BadRequestException('OAuth state is invalid or expired');
    const { codeVerifier, tenantId, inviteToken } = JSON.parse(raw) as { codeVerifier: string; tenantId?: string; inviteToken?: string };

    const tokenSet = await client.callback(this.env.OIDC_REDIRECT_URI, query, { state: query.state, code_verifier: codeVerifier });
    const claims = tokenSet.claims();
    if (!claims.email || claims.email_verified === false) throw new BadRequestException('OAuth provider did not return a verified email');

    const email = claims.email.toLowerCase();
    const provider = new URL(this.env.OIDC_ISSUER).hostname;
    const existing = await this.prisma.user.findUnique({ where: { email } });
    const user = existing
      ? await this.prisma.user.update({
          where: { id: existing.id },
          data: { oauthProvider: existing.oauthProvider ?? provider, oauthSubject: existing.oauthSubject ?? claims.sub },
        })
      : await this.prisma.user.create({
          data: { email, name: claims.name ?? email.split('@')[0], oauthProvider: provider, oauthSubject: claims.sub },
        });
    return { user, tenantId, inviteToken };
  }
}
