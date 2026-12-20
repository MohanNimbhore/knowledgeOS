/**
 * Middleware to add a unique request ID to each request.
 * Validates incoming request IDs; generates a new one if invalid or missing.
 */

const crypto = require('crypto');

// UUID validation pattern (simple)
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// Max length for custom request IDs to prevent abuse
const MAX_REQUEST_ID_LENGTH = 128;

/**
 * Validate an incoming request ID.
 * @param {string} id - Request ID from header
 * @returns {boolean} True if valid
 */
function isValidRequestId(id) {
  if (!id || typeof id !== 'string') return false;
  if (id.length > MAX_REQUEST_ID_LENGTH) return false;
  // Allow UUIDs or safe alphanumeric strings with dashes/underscores
  if (UUID_PATTERN.test(id)) return true;
  return /^[a-zA-Z0-9_-]+$/.test(id);
}

/**
 * Middleware to add a unique request ID to each request.
 * @param {import('express').Request} _req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
function requestIdMiddleware(_req, res, next) {
  const incomingId = _req.headers['x-request-id'];
  const requestId = isValidRequestId(incomingId) ? incomingId : crypto.randomUUID();
  res.setHeader('X-Request-Id', requestId);
  _req.requestId = requestId;
  next();
}

/**
 * Get the request ID from an Express request object.
 * @param {import('express').Request} req - Express request
 * @returns {string|undefined}
 */
function getRequestId(req) {
  return req.requestId;
}

/**
 * Get headers for downstream service calls, including request ID propagation.
 * @param {import('express').Request} req - Express request
 * @returns {Object} Headers object with X-Request-Id
 */
function getDownstreamHeaders(req) {
  const headers = {};
  const requestId = getRequestId(req);
  if (requestId) {
    headers['X-Request-Id'] = requestId;
  }
  return headers;
}

module.exports = {
  requestIdMiddleware,
  getRequestId,
  getDownstreamHeaders,
  isValidRequestId,
};
