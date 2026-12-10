import { CallHandler, Controller, ExecutionContext, Get, Global, Header, Injectable, Module, NestInterceptor } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Observable, tap } from 'rxjs';
import client from 'prom-client';
import type { Request, Response } from 'express';
import { Public } from '../decorators';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

/** HTTP latency histogram, labelled by route template (not raw URL) to keep cardinality bounded. */
export const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

/** Specific SLO instruments (SC-004 task move, SC-007 dashboard). */
export const taskMoveDuration = new client.Histogram({
  name: 'task_move_duration_seconds',
  help: 'Latency of task move operations (SC-004)',
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [registry],
});
export const boardLoadDuration = new client.Histogram({
  name: 'board_load_duration_seconds',
  help: 'Latency of board load operations',
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [registry],
});
export const reportDuration = new client.Histogram({
  name: 'report_query_duration_seconds',
  help: 'Latency of report queries (SC-007)',
  labelNames: ['report'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10],
  registers: [registry],
});
export const dbQueryDuration = new client.Histogram({
  name: 'db_query_duration_seconds',
  help: 'Latency of named database units of work',
  labelNames: ['name'] as const,
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
  registers: [registry],
});
export const rateLimitedCounter = new client.Counter({
  name: 'rate_limited_requests_total',
  help: 'Requests rejected with 429, per tenant',
  labelNames: ['tenant_id'] as const,
  registers: [registry],
});
export const realtimeEventsCounter = new client.Counter({
  name: 'realtime_events_published_total',
  help: 'WebSocket events published',
  labelNames: ['event'] as const,
  registers: [registry],
});
export const auditEventsCounter = new client.Counter({
  name: 'audit_events_total',
  help: 'Audit log entries written',
  labelNames: ['action'] as const,
  registers: [registry],
});

@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const end = httpDuration.startTimer();
    const route = (req.route?.path as string | undefined) ?? req.path;
    return next.handle().pipe(
      tap({
        next: () => end({ method: req.method, route, status: String(res.statusCode) }),
        error: (err) => end({ method: req.method, route, status: String(err?.status ?? 500) }),
      }),
    );
  }
}

@Controller()
export class MetricsController {
  @Public()
  @Get('metrics')
  @Header('Content-Type', client.Registry.PROMETHEUS_CONTENT_TYPE)
  async metrics(): Promise<string> {
    return registry.metrics();
  }
}

@Global()
@Module({
  controllers: [MetricsController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: HttpMetricsInterceptor }],
})
export class MetricsModule {}
