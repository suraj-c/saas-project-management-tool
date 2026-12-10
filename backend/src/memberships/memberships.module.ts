import { Module, forwardRef } from '@nestjs/common';
import { MembershipService } from './membership.service';
import { MembershipController } from './membership.controller';
import { EmailProcessor } from './jobs/send-invitation.job';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [forwardRef(() => AuthModule), UsersModule],
  controllers: [MembershipController],
  providers: [MembershipService, EmailProcessor],
  exports: [MembershipService],
})
export class MembershipsModule {}
