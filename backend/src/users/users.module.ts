import { Module, forwardRef } from '@nestjs/common';
import { UserService } from './user.service';
import { PreferencesController } from './preferences.controller';
import { ErasureService } from './erasure/erasure.service';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [forwardRef(() => AuthModule)],
  controllers: [PreferencesController],
  providers: [UserService, ErasureService],
  exports: [UserService],
})
export class UsersModule {}
