import { Module } from '@nestjs/common';
import { JwtModule as NestJwtModule } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { ENV, Env } from '../config/env';

/** Access token claims. `tid` (tenant), `mid` (membership) and `role` are server-derived. */
export interface AccessTokenPayload {
  sub: string;
  tid: string;
  mid: string;
  role: Role;
  type: 'access';
}

@Module({
  imports: [
    NestJwtModule.registerAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        secret: env.JWT_SECRET,
        signOptions: { expiresIn: env.JWT_ACCESS_TTL_SECONDS, issuer: 'pmtool', algorithm: 'HS256' },
        verifyOptions: { issuer: 'pmtool', algorithms: ['HS256'] },
      }),
    }),
  ],
  exports: [NestJwtModule],
})
export class JwtModule {}
