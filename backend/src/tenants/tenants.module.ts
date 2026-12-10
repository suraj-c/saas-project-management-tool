import { Module } from '@nestjs/common';
import { TenantService } from './tenant.service';
import { TenantController } from './tenant.controller';
import { TenantExportService } from './export/tenant-export.service';
import { RealtimeServiceModule } from '../realtime/realtime.service';

@Module({
  imports: [RealtimeServiceModule],
  controllers: [TenantController],
  providers: [TenantService, TenantExportService],
  exports: [TenantService, TenantExportService],
})
export class TenantsModule {}
