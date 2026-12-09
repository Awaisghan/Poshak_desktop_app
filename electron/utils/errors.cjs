const { ZodError } = require('zod');

class AppError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Standard success envelope for IPC responses.
 * @template T
 * @param {T} data
 * @returns {{ ok: true, data: T }}
 */
function ok(data) {
  return { ok: true, data };
}

/**
 * Normalizes any thrown error into a safe, serializable IPC error envelope.
 * Internal stack traces are never exposed to the renderer.
 *
 * @param {unknown} error
 * @returns {{ ok: false, error: { code: string, message: string } }}
 */
function normalizeError(error) {
  if (error instanceof AppError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
      },
    };
  }

  if (error instanceof ZodError) {
    const firstIssue = error.issues[0];
    const field = firstIssue?.path?.join('.') || 'input';
    return {
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: `${field}: ${firstIssue?.message || 'Invalid input'}`,
      },
    };
  }

  if (error instanceof Error) {
    return {
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected application error occurred.',
      },
    };
  }

  return {
    ok: false,
    error: {
      code: 'UNKNOWN_ERROR',
      message: 'An unknown error occurred.',
    },
  };
}

module.exports = {
  AppError,
  ok,
  normalizeError,
};
