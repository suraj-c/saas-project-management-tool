import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { ThrottlerException } from '@nestjs/throttler';

/** RFC 7807 problem-details body. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  correlationId?: string;
  errors?: unknown;
}

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
};

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let detail: string | undefined;
    let errors: unknown;

    if (exception instanceof ThrottlerException) {
      status = 429;
      detail = 'Rate limit exceeded for this user or workspace. Retry shortly.';
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') detail = body;
      else if (body && typeof body === 'object') {
        const b = body as Record<string, unknown>;
        detail = Array.isArray(b.message) ? (b.message as string[]).join('; ') : (b.message as string | undefined);
        errors = b.errors;
      }
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2025') {
        status = 404;
        detail = 'The requested resource was not found';
      } else if (exception.code === 'P2002') {
        status = 409;
        detail = 'A resource with the same unique value already exists';
      } else if (exception.code === 'P2003') {
        status = 422;
        detail = 'Referenced resource does not exist';
      }
    }

    if (status >= 500) {
      this.logger.error(exception instanceof Error ? exception.stack ?? exception.message : String(exception));
      detail = 'An unexpected error occurred';
    }

    const problem: ProblemDetails = {
      type: `https://httpstatuses.io/${status}`,
      title: TITLES[status] ?? 'Error',
      status,
      detail,
      instance: req?.originalUrl,
      correlationId: req?.id ? String(req.id) : undefined,
      ...(errors ? { errors } : {}),
    };

    res.status(status).type('application/problem+json').send(problem);
  }
}
