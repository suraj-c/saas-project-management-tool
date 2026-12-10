import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { AuthContext, roleAtLeast } from '../auth-context';

export const ROLES_KEY = 'minRole';

/** Minimum role required for a handler/controller. Hierarchy: admin > manager > member > viewer. */
export const Roles = (minRole: Role) => SetMetadata(ROLES_KEY, minRole);

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const minRole = this.reflector.getAllAndOverride<Role | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!minRole) return true;
    const auth = context.switchToHttp().getRequest().auth as AuthContext | undefined;
    if (!auth) return false;
    if (!roleAtLeast(auth.role, minRole)) {
      throw new ForbiddenException(`This action requires the ${minRole} role or higher`);
    }
    return true;
  }
}
