import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Dev/test-only middleware validating requests AND responses against the
 * OpenAPI contract (Constitution Principle IV). Enabled via OPENAPI_VALIDATION=true.
 */
export function applyOpenApiValidator(app: INestApplication): void {
  const candidates = [
    resolve(process.cwd(), '../specs/001-build-me-multi/contracts/openapi.yaml'),
    resolve(process.cwd(), 'specs/001-build-me-multi/contracts/openapi.yaml'),
    resolve(__dirname, '../../../../specs/001-build-me-multi/contracts/openapi.yaml'),
  ];
  const apiSpec = candidates.find((p) => existsSync(p));
  if (!apiSpec) {
    Logger.warn('OPENAPI_VALIDATION enabled but openapi.yaml not found; skipping', 'OpenApiValidator');
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const OpenApiValidator = require('express-openapi-validator');
  app.use(
    OpenApiValidator.middleware({
      apiSpec,
      validateRequests: { allowUnknownQueryParameters: false },
      validateResponses: { onError: (err: Error, _body: unknown, req: { originalUrl: string }) => Logger.warn(`${req.originalUrl}: ${err.message}`, 'OpenApiValidator') },
      ignorePaths: /^\/(metrics|health|api\/v1\/auth\/google)/,
      validateSecurity: false,
    }),
  );
  Logger.log(`Validating against ${apiSpec}`, 'OpenApiValidator');
}
