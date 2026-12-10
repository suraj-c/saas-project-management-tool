import { Module } from '@nestjs/common';
import { ReportService } from './report.service';
import { ExportProcessor, ExportService } from './export.service';
import { ReportController } from './report.controller';
import { RealtimeServiceModule } from '../realtime/realtime.service';
import { TenantsModule } from '../tenants/tenants.module';

@Module({
  imports: [RealtimeServiceModule, TenantsModule],
  controllers: [ReportController],
  providers: [ReportService, ExportService, ExportProcessor],
})
export class ReportsModule {}
