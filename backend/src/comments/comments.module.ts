import { Module } from '@nestjs/common';
import { CommentService } from './comment.service';
import { CommentController } from './comment.controller';
import { ActivityModule } from '../activity/activity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RealtimeServiceModule } from '../realtime/realtime.service';

@Module({
  imports: [ActivityModule, NotificationsModule, RealtimeServiceModule],
  controllers: [CommentController],
  providers: [CommentService],
})
export class CommentsModule {}
