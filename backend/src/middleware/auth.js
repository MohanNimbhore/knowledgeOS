/**
 * Authentication middleware - verifies access token from Authorization header.
 */

const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { findUserById } = require('../models/user');
const { AppError } = require('./errorHandler');

/**
 * Extract bearer token from Authorization header.
 * @param {string} header - Authorization header value
 * @returns {string|null} Token string or null
 */
function extractBearerToken(header) {
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7);
}

/**
 * Middleware to authenticate requests using a JWT access token.
 * Sets req.user with the decoded token payload and user record.
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
function authenticate(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = extractBearerToken(authHeader);

  if (!token) {
    return next(new AppError('Missing or invalid authorization header', 401, 'UNAUTHORIZED'));
  }

  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, (err, payload) => {
    if (err) return null;
    return payload;
  });

  if (!decoded) {
    return next(new AppError('Invalid or expired access token', 401, 'UNAUTHORIZED'));
  }

  // Attach user info to request
  req.user = {
    id: decoded.sub,
    email: decoded.email,
    organizationId: decoded.orgId || null,
    role: decoded.role || null,
    orgName: decoded.orgName || null,
    orgSlug: decoded.orgSlug || null,
  };

  next();
}

/**
 * Optional authentication - verifies token if present but doesn't fail if absent.
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
function optionalAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = extractBearerToken(authHeader);

  if (token) {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, (err, payload) => {
      if (err) return null;
      return payload;
    });

    if (decoded) {
      req.user = {
        id: decoded.sub,
        email: decoded.email,
        organizationId: decoded.orgId || null,
        role: decoded.role || null,
        orgName: decoded.orgName || null,
        orgSlug: decoded.orgSlug || null,
      };
    }
  }

  next();
}

module.exports = {
  authenticate,
  optionalAuth,
  extractBearerToken,
};
