import { Module, forwardRef } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from './jwt.module';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './guards/auth.guard';
import { RolesGuard } from '../common/rbac/roles.guard';
import { SessionRevocationService } from './session-revocation.service';
import { OidcStrategy } from './strategies/oidc.strategy';
import { UsersModule } from '../users/users.module';
import { TenantsModule } from '../tenants/tenants.module';
import { MembershipsModule } from '../memberships/memberships.module';

@Module({
  imports: [JwtModule, UsersModule, TenantsModule, forwardRef(() => MembershipsModule)],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionRevocationService,
    OidcStrategy,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, SessionRevocationService, JwtModule],
})
export class AuthModule {}
