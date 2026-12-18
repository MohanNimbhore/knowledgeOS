/**
 * Middleware to add a unique request ID to each request.
 * @param {import('express').Request} _req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
function requestIdMiddleware(_req, res, next) {
  const requestId = _req.headers['x-request-id'] || crypto.randomUUID();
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

module.exports = {
  requestIdMiddleware,
  getRequestId,
};
