import { trace } from '@opentelemetry/api';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { Request } from 'express';

/** Adds tenant/user attributes to the active span so traces can be filtered per tenant. */
@Injectable()
export class TracingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request & { auth?: { tenantId: string; userId: string }; id?: string }>();
    const span = trace.getActiveSpan();
    if (span) {
      if (req.auth) {
        span.setAttribute('tenant.id', req.auth.tenantId);
        span.setAttribute('user.id', req.auth.userId);
      }
      if (req.id) span.setAttribute('correlation.id', String(req.id));
    }
    return next.handle().pipe(tap({ error: (e) => span?.recordException(e) }));
  }
}
