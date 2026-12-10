import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ENV, Env } from '../../config/env';
import { IS_PUBLIC_KEY } from '../../common/decorators';
import { TenantAwarePrismaService } from '../../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../../common/auth-context';
import { AccessTokenPayload } from '../jwt.module';

/**
 * Validates the bearer JWT and re-loads the membership from the database on
 * every request so role changes and removals take effect immediately
 * (spec US1 AS-4, edge case "removed while active session").
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly db: TenantAwarePrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const req = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException('Missing bearer token');
    }

    let payload: AccessTokenPayload;
    try {
      payload = this.jwt.verify<AccessTokenPayload>(token, { secret: this.env.JWT_SECRET });
    } catch {
      if (isPublic) return true;
      throw new UnauthorizedException('Invalid or expired token');
    }
    if (payload.type !== 'access') throw new UnauthorizedException('Wrong token type');

    const membership = await this.db.forTenant(payload.tid).membership.findFirst({
      where: { id: payload.mid, userId: payload.sub, status: 'active' },
      include: { user: { select: { email: true, name: true } } },
    });
    if (!membership) {
      if (isPublic) return true;
      throw new UnauthorizedException('Membership is no longer active');
    }

    req.auth = {
      userId: membership.userId,
      tenantId: membership.tenantId,
      membershipId: membership.id,
      role: membership.role,
      email: membership.user.email,
      name: membership.user.name,
    };
    return true;
  }
}
