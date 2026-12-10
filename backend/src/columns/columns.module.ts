import { Module } from '@nestjs/common';
import { ColumnService } from './column.service';
import { ColumnController } from './column.controller';
import { RealtimeServiceModule } from '../realtime/realtime.service';

@Module({
  imports: [RealtimeServiceModule],
  controllers: [ColumnController],
  providers: [ColumnService],
})
export class ColumnsModule {}
