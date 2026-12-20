/**
 * CSRF protection middleware.
 *
 * Uses the double-submit cookie pattern:
 * - A CSRF token is set as a non-HttpOnly cookie (`XSRF-TOKEN`) so the
 *   frontend can read it and include it in the `X-XSRF-TOKEN` header.
 * - The server validates that the header value matches the cookie value
 *   for all state-changing methods (POST, PUT, PATCH, DELETE).
 * - Safe methods (GET, HEAD, OPTIONS) are not protected.
 *
 * The frontend axios client automatically reads the `XSRF-TOKEN` cookie
 * and sends it as `X-XSRF-TOKEN` header (standard convention).
 */

const crypto = require('crypto');
const { env } = require('../config/env');
const { AppError } = require('./errorHandler');

// Methods that do not require CSRF protection.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Methods that require CSRF validation.
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const CSRF_COOKIE_NAME = 'XSRF-TOKEN';
const CSRF_HEADER_NAME = 'x-xsrf-token';

/**
 * Generate a random CSRF token.
 * @returns {string} Random token string
 */
function generateCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * CSRF middleware factory.
 * @param {Object} options
 * @param {boolean} [options.enabled] - Whether CSRF protection is enabled (default true)
 * @returns {Function} Express middleware
 */
function csrfProtection({ enabled = true } = {}) {
  return (req, res, next) => {
    // Only protect state-changing methods
    if (!STATE_CHANGING_METHODS.has(req.method)) {
      return next();
    }

    if (!enabled) {
      return next();
    }

    const cookieToken = req.cookies[CSRF_COOKIE_NAME];
    const headerToken = req.headers[CSRF_HEADER_NAME];

    // No CSRF cookie set yet - this is a fresh client. Set the cookie
    // and allow the request to proceed once so the client can bootstrap.
    if (!cookieToken) {
      const token = generateCsrfToken();
      res.cookie(CSRF_COOKIE_NAME, token, {
        httpOnly: false, // JS must be able to read it
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 24 * 60 * 60 * 1000, // 24 hours
      });
      // Attach token to request so downstream handlers can read it if needed
      req.csrfToken = token;
      return next();
    }

    // Validate the header token matches the cookie token
    if (!headerToken) {
      return next(
        new AppError('CSRF token missing', 403, 'CSRF_TOKEN_MISSING')
      );
    }

    if (headerToken !== cookieToken) {
      return next(
        new AppError('CSRF token mismatch', 403, 'CSRF_TOKEN_MISMATCH')
      );
    }

    next();
  };
}

/**
 * Middleware to set a fresh CSRF token cookie on responses.
 * Used on authentication responses (login, register, refresh) so the
 * frontend always has a current token.
 * @returns {Function} Express middleware
 */
function setCsrfToken(req, res, next) {
  const originalJson = res.json;
  res.json = function (body) {
    // Only set/rotate CSRF token on successful responses
    if (res.statusCode < 400) {
      const existing = req.cookies[CSRF_COOKIE_NAME];
      if (!existing) {
        const token = generateCsrfToken();
        res.cookie(CSRF_COOKIE_NAME, token, {
          httpOnly: false,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          maxAge: 24 * 60 * 60 * 1000,
        });
      }
    }
    return originalJson.call(this, body);
  };
  next();
}

module.exports = {
  csrfProtection,
  setCsrfToken,
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
};
