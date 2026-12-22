import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

/** An error answered with the Error schema of Annex B. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly extra: Record<string, unknown> = {},
    public readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** A redirect to the canonical URL of a register state (API-5.3-11). */
export class RedirectSignal extends Error {
  constructor(
    public readonly status: 307 | 308,
    public readonly location: string,
  ) {
    super('redirect');
  }
}

const ERROR_CODES: Record<number, string> = {
  400: 'invalid_request',
  404: 'not_found',
  406: 'not_acceptable',
  409: 'state_not_available',
  410: 'cursor_gone',
  429: 'too_many_requests',
  500: 'internal_error',
  503: 'not_ready',
};

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('ApiExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof RedirectSignal) {
      res
        .status(exception.status)
        .setHeader('Location', exception.location)
        .setHeader('Cache-Control', exception.status === 308 ? 'public, max-age=31536000, immutable' : 'no-cache')
        .end();
      return;
    }
    let status = 500;
    let message = 'Internal error';
    let extra: Record<string, unknown> = {};
    let headers: Record<string, string> = {};
    if (exception instanceof ApiError) {
      ({ status, extra, headers } = exception);
      message = exception.message;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      message = exception.message;
    } else {
      this.log.error(exception instanceof Error ? exception.stack : String(exception));
    }
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res
      .status(status)
      .type('application/json')
      .setHeader('Cache-Control', 'no-store')
      .send(JSON.stringify({ error: ERROR_CODES[status] ?? 'error', message, ...extra }));
  }
}
