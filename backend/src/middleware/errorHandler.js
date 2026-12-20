/**
 * Custom application error with status code and code.
 */
class AppError extends Error {
  /**
   * @param {string} message - Error message
   * @param {number} [statusCode=500] - HTTP status code
   * @param {string} [code='INTERNAL_SERVER_ERROR'] - Error code
   */
  constructor(message, statusCode = 500, code = 'INTERNAL_SERVER_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    Error.prototype.constructor.call(this, message);
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

/**
 * Centralized error handling middleware.
 * @param {Error} err - Error object
 * @param {import('express').Request} _req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} _next - Express next function
 */
function errorHandler(err, _req, res, _next) {
  const statusCode = err.statusCode || 500;
  const isOperational = err.isOperational ?? false;

  // Log unexpected errors
  if (!isOperational) {
    console.error('Unexpected error:', err);
  }

  const response = {
    error: {
      code: err.code || 'INTERNAL_SERVER_ERROR',
      message: isOperational ? err.message : 'Internal server error',
    },
  };

  // Include request ID in error response for traceability
  if (_req.requestId) {
    response.error.requestId = _req.requestId;
  }

  // Log full stack trace server-side only - never include in responses
  console.error('Error:', err.message, err.stack);

  return res.status(statusCode).json(response);
}

/**
 * Wraps an async route handler to catch errors and pass to next.
 * @param {Function} fn - Async route handler
 * @returns {Function} Express middleware function
 */
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = {
  errorHandler,
  AppError,
  asyncHandler,
};
