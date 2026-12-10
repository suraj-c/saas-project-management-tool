import { ArgumentMetadata, BadRequestException, Body, Injectable, PipeTransform, Query, Param } from '@nestjs/common';
import { ZodError, ZodSchema, z } from 'zod';

@Injectable()
export class ZodValidationPipe<T extends ZodSchema> implements PipeTransform {
  constructor(private readonly schema: T) {}

  transform(value: unknown, _metadata: ArgumentMetadata): z.infer<T> {
    try {
      return this.schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new BadRequestException({
          message: 'Validation failed',
          errors: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      throw err;
    }
  }
}

export const ZodBody = <T extends ZodSchema>(schema: T) => Body(new ZodValidationPipe(schema));
export const ZodQuery = <T extends ZodSchema>(schema: T) => Query(new ZodValidationPipe(schema));
export const ZodParam = <T extends ZodSchema>(name: string, schema: T) => Param(name, new ZodValidationPipe(schema));

export const uuid = z.string().uuid();
export const UuidParam = (name = 'id') => ZodParam(name, uuid);
