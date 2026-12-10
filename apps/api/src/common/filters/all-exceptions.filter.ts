import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { ERROR_CODES, ERROR_STATUS, type ApiErrorBody, type ErrorCode } from '@hrp/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ApiException } from '../errors/api-exception';
import { createLogger } from '../logger/logger';
import { toDetails } from '../pipes/zod-validation.pipe';
import { getTraceId } from '../trace/trace-context';

const logger = createLogger('http');

/**
 * Filtre global : **toute** réponse d'erreur passe ici et sort au format
 * unique `{ code, message, details?, traceId }` (HRP-007).
 *
 * Une erreur non interceptée ne divulgue ni trace d'exécution ni requête SQL :
 * le détail part dans les journaux, le client ne reçoit que `traceId` pour
 * permettre le rapprochement (HRP-008, CA-2).
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();
    const traceId = getTraceId();

    const { status, body, logLevel, internal } = this.describe(exception, traceId);

    logger[logLevel](`${request.method} ${request.url} → ${status} ${body.code}`, {
      method: request.method,
      path: request.url,
      status,
      code: body.code,
      ...(internal ? { error: internal } : {}),
    });

    response.status(status).json(body);
  }

  private describe(
    exception: unknown,
    traceId: string,
  ): {
    status: number;
    body: ApiErrorBody;
    logLevel: 'warn' | 'error';
    internal?: { name: string; message: string; stack?: string };
  } {
    if (exception instanceof ApiException) {
      return {
        status: exception.status,
        body: {
          code: exception.code,
          message: exception.message,
          ...(exception.details ? { details: exception.details } : {}),
          traceId,
        },
        logLevel: exception.status >= 500 ? 'error' : 'warn',
      };
    }

    if (exception instanceof z.ZodError) {
      return {
        status: ERROR_STATUS[ERROR_CODES.VALIDATION_FAILED],
        body: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: 'Request validation failed',
          details: toDetails(exception),
          traceId,
        },
        logLevel: 'warn',
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return {
        status,
        body: {
          code: codeForStatus(status),
          message: exception.message,
          traceId,
        },
        logLevel: status >= 500 ? 'error' : 'warn',
      };
    }

    // Erreur non prévue : message générique au client, détail dans le journal.
    const error = exception instanceof Error ? exception : new Error(String(exception));
    return {
      status: ERROR_STATUS[ERROR_CODES.INTERNAL_ERROR],
      body: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Internal server error',
        traceId,
      },
      logLevel: 'error',
      internal: {
        name: error.name,
        message: error.message,
        ...(error.stack ? { stack: error.stack } : {}),
      },
    };
  }
}

function codeForStatus(status: number): ErrorCode {
  const match = (Object.entries(ERROR_STATUS) as [ErrorCode, number][]).find(
    ([, value]) => value === status,
  );
  return match?.[0] ?? ERROR_CODES.INTERNAL_ERROR;
}
