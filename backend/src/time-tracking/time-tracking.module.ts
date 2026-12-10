import { Module } from '@nestjs/common';
import { TimerService } from './timer.service';
import { TimeEntryService } from './time-entry.service';
import { TimerController } from './timer.controller';
import { TimeEntryController } from './time-entry.controller';
import { RealtimeServiceModule } from '../realtime/realtime.service';

@Module({
  imports: [RealtimeServiceModule],
  controllers: [TimerController, TimeEntryController],
  providers: [TimerService, TimeEntryService],
  exports: [TimerService, TimeEntryService],
})
export class TimeTrackingModule {}
