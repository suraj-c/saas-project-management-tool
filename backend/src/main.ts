import 'reflect-metadata';
import { startTracing } from './common/tracing/tracing';
startTracing();

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger as PinoLogger } from 'nestjs-pino';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { loadEnv } from './config/env';
import { applyOpenApiValidator } from './common/openapi/openapi-validator.middleware';
import { StorageService } from './common/storage/storage.module';

export async function createApp(): Promise<NestExpressApplication> {
  const env = loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useLogger(app.get(PinoLogger));
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    helmet({
      // The API serves JSON only; the SPA is served separately. Strict CSP for any HTML (e.g. error pages).
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
      hsts: env.NODE_ENV === 'production' ? { maxAge: 15552000, includeSubDomains: true } : false,
    }),
  );
  app.enableCors({
    origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Correlation-Id'],
    exposedHeaders: ['X-Correlation-Id'],
  });
  app.setGlobalPrefix('api/v1', { exclude: ['metrics', 'health'] });
  if (env.OPENAPI_VALIDATION && env.NODE_ENV !== 'production') applyOpenApiValidator(app);
  app.enableShutdownHooks();
  return app;
}

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const app = await createApp();
  await app.get(StorageService).ensureBucket();
  await app.listen(env.PORT);
  app.get(PinoLogger).log(`API listening on :${env.PORT} (prefix /api/v1, ws /realtime)`);
}

if (require.main === module) {
  bootstrap().catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
}
