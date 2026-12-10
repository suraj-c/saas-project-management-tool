import { Module } from '@nestjs/common';
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv } from '../../config/env';

/**
 * Structured JSON logging (Pino). Every request log line carries
 * `correlation_id`, `request_id`, and, once authenticated, `tenant_id` and `user_id`.
 * PII (emails, names, bodies) is never logged. Authorization headers are redacted.
 */
@Module({
  imports: [
    PinoLoggerModule.forRoot({
      pinoHttp: {
        level: loadEnv().LOG_LEVEL,
        genReqId: (req: IncomingMessage, res: ServerResponse) => {
          const incoming = req.headers['x-correlation-id'];
          const id = (Array.isArray(incoming) ? incoming[0] : incoming) || randomUUID();
          res.setHeader('x-correlation-id', id);
          return id;
        },
        customProps: (req) => {
          const auth = (req as IncomingMessage & { auth?: { tenantId: string; userId: string } }).auth;
          return {
            correlation_id: (req as IncomingMessage & { id?: string }).id,
            request_id: (req as IncomingMessage & { id?: string }).id,
            tenant_id: auth?.tenantId,
            user_id: auth?.userId,
          };
        },
        autoLogging: { ignore: (req) => req.url === '/metrics' || req.url === '/health' },
        redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        serializers: {
          req: (req) => ({ id: req.id, method: req.method, url: req.url }),
          res: (res) => ({ statusCode: res.statusCode }),
        },
        transport:
          loadEnv().NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
      },
    }),
  ],
  exports: [PinoLoggerModule],
})
export class LoggerModule {}
