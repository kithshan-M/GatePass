import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z, ZodError } from 'zod';
import { AppError, NotFoundError, ValidationError } from '../lib/errors.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`));
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let error: AppError;
  if (err instanceof AppError) {
    error = err;
  } else if (err instanceof ZodError) {
    error = new ValidationError({
      ...z.flattenError(err),
      // Full paths for nested input (e.g. "seatMap.sections.2.rows"), which flattening loses.
      issues: err.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    });
  } else if (isBodyParserError(err)) {
    error = new AppError(err.status, 'BAD_REQUEST', 'Malformed request body');
  } else {
    req.log.error({ err }, 'Unhandled error');
    error = new AppError(500, 'INTERNAL_ERROR', 'Something went wrong');
  }

  res.status(error.statusCode).json({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
      requestId: req.id,
    },
  });
};

function isBodyParserError(err: unknown): err is { status: number; type: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    'status' in err &&
    typeof (err as { status: unknown }).status === 'number' &&
    (err as { status: number }).status < 500
  );
}
