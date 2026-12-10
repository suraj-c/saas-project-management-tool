import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from './config/config.module';
import { LoggerModule } from './common/logging/logger.module';
import { PrismaModule } from './common/prisma/prisma.module';
import { RedisModule } from './common/redis/redis.module';
import { MetricsModule } from './common/metrics/metrics.module';
import { AppThrottlerModule } from './common/throttler/throttler.module';
import { AuditModule } from './common/audit/audit-log.service';
import { QueueModule } from './common/queue/queue.module';
import { StorageModule } from './common/storage/storage.module';
import { EmailModule } from './common/email/email.module';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import { TracingInterceptor } from './common/tracing/tracing.interceptor';
import { HealthController } from './common/health/health.controller';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { TenantsModule } from './tenants/tenants.module';
import { MembershipsModule } from './memberships/memberships.module';
import { ProjectsModule } from './projects/projects.module';
import { BoardsModule } from './boards/boards.module';
import { ColumnsModule } from './columns/columns.module';
import { TasksModule } from './tasks/tasks.module';
import { CommentsModule } from './comments/comments.module';
import { NotificationsModule } from './notifications/notifications.module';
import { TimeTrackingModule } from './time-tracking/time-tracking.module';
import { ReportsModule } from './reports/reports.module';
import { RealtimeModule } from './realtime/realtime.gateway';

@Module({
  imports: [
    ConfigModule,
    LoggerModule,
    PrismaModule,
    RedisModule,
    MetricsModule,
    AppThrottlerModule,
    AuditModule,
    QueueModule,
    StorageModule,
    EmailModule,
    AuthModule,
    UsersModule,
    TenantsModule,
    MembershipsModule,
    ProjectsModule,
    BoardsModule,
    ColumnsModule,
    TasksModule,
    CommentsModule,
    NotificationsModule,
    TimeTrackingModule,
    ReportsModule,
    RealtimeModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    { provide: APP_INTERCEPTOR, useClass: TracingInterceptor },
  ],
})
export class AppModule {}
