/**
 * Base class for errors that are safe to expose to API clients.
 * Anything that is not an AppError is treated as an internal error.
 */
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', details?: unknown) {
    super(400, 'BAD_REQUEST', message, details);
  }
}

export class ValidationError extends AppError {
  constructor(details: unknown, message = 'Request validation failed') {
    super(422, 'VALIDATION_FAILED', message, details);
  }
}

export interface Issue {
  /** Dotted path into the request body, e.g. "tiers.1.sectionIds". */
  path: string;
  message: string;
}

/**
 * A ValidationError for rules checked in services (after schema parsing),
 * shaped like the errors produced from zod so clients handle both the same way.
 */
export function validationFailed(issues: Issue[], message?: string): ValidationError {
  const fieldErrors: Record<string, string[]> = {};
  const formErrors: string[] = [];
  for (const issue of issues) {
    const field = issue.path.split('.')[0];
    if (field) (fieldErrors[field] ??= []).push(issue.message);
    else formErrors.push(issue.message);
  }
  return new ValidationError({ formErrors, fieldErrors, issues }, message);
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(403, 'FORBIDDEN', message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflict', details?: unknown) {
    super(409, 'CONFLICT', message, details);
  }
}
