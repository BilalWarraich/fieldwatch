import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { DatabaseError } from 'pg';

/**
 * Translate database constraint failures into HTTP errors. Because tenant integrity is
 * enforced with composite foreign keys, a cross-tenant reference surfaces here as 23503.
 */
@Catch()
export class ErrorsFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (err instanceof HttpException) {
      const body = err.getResponse();
      res.status(err.getStatus()).json(typeof body === 'string' ? { statusCode: err.getStatus(), message: body } : body);
      return;
    }
    if (err instanceof DatabaseError) {
      const map: Record<string, [number, string]> = {
        '23505': [HttpStatus.CONFLICT, 'That already exists'],
        '23503': [HttpStatus.UNPROCESSABLE_ENTITY, 'A referenced record does not exist in this organisation'],
        '42501': [HttpStatus.FORBIDDEN, 'Not allowed'],
        '22P02': [HttpStatus.BAD_REQUEST, 'Malformed identifier'],
      };
      const hit = err.code ? map[err.code] : undefined;
      if (hit) {
        res.status(hit[0]).json({ statusCode: hit[0], message: hit[1], constraint: err.constraint });
        return;
      }
    }
    this.log.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    res.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}
