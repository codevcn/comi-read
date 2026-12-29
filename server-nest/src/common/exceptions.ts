import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

export class KavitaException extends HttpException {
  constructor(message: string, status: HttpStatus = HttpStatus.BAD_REQUEST) {
    super(message, status);
  }
}

export class KavitaNotFoundException extends HttpException {
  constructor(message = 'Not found') {
    super(message, HttpStatus.NOT_FOUND);
  }
}

export class KavitaUnauthenticatedException extends HttpException {
  constructor(message = 'Unauthorized') {
    super(message, HttpStatus.UNAUTHORIZED);
  }
}

export interface ApiExceptionBody {
  statusCode: number;
  message: string;
  details: string | null;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  constructor(private readonly isDevelopment: boolean) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    if (response.headersSent) {
      return;
    }

    if (exception instanceof KavitaNotFoundException) {
      response.status(HttpStatus.NOT_FOUND).end();
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const resp = exception.getResponse();
      let message = exception.message;
      let details: string | null = null;
      if (typeof resp === 'string') {
        message = resp;
      } else if (typeof resp === 'object' && resp !== null) {
        const obj = resp as Record<string, unknown>;
        if (Array.isArray(obj.message)) {
          message = obj.message.join('; ');
        } else if (typeof obj.message === 'string') {
          message = obj.message;
        }
        if (this.isDevelopment && typeof obj.error === 'string') {
          details = obj.error;
        }
      }

      if (status >= 500) {
        this.logger.error(`${request.method} ${request.originalUrl} -> ${status}: ${message}`);
      }

      const body: ApiExceptionBody = { statusCode: status, message, details };
      response.status(status).json(body);
      return;
    }

    const err = exception instanceof Error ? exception : new Error(String(exception));
    this.logger.error(
      `Unhandled exception on ${request.method} ${request.originalUrl}: ${err.message}`,
      this.isDevelopment ? err.stack : undefined,
    );

    const body: ApiExceptionBody = {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: this.isDevelopment ? err.message || 'Internal Server Error' : 'Internal Server Error',
      details: this.isDevelopment ? (err.stack ?? null) : null,
    };
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(body);
  }
}
