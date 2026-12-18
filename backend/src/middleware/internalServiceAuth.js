/**
 * Internal service-to-service authentication middleware.
 * Validates a shared secret token for internal endpoints (S3 events, ingestion workers).
 * Regular user JWTs are NOT accepted on these endpoints.
 */

const { env } = require('../config/env');
const { AppError } = require('./errorHandler');

/**
 * Middleware to authenticate internal service requests using a shared secret token.
 * The token is sent via the X-Internal-Service-Token header.
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
function authenticateInternalService(req, res, next) {
  const token = req.headers['x-internal-service-token'];

  if (!token) {
    return next(new AppError('Missing internal service token', 401, 'UNAUTHORIZED'));
  }

  if (token !== env.INTERNAL_SERVICE_TOKEN) {
    return next(new AppError('Invalid internal service token', 401, 'UNAUTHORIZED'));
  }

  next();
}

module.exports = {
  authenticateInternalService,
};
