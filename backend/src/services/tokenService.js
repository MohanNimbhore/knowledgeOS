/**
 * Token service for JWT access tokens and refresh tokens.
 */

const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { createRefreshToken, findRefreshToken, revokeRefreshToken } = require('../models/refreshToken');

/**
 * Generate a signed access token.
 * @param {Object} user - User object
 * @param {string} user.id - User UUID
 * @param {string} user.email - User email
 * @param {string} [user.organizationId] - Current organization UUID
 * @param {string} [user.role] - User role in organization
 * @param {string} [user.orgName] - Current organization name
 * @param {string} [user.orgSlug] - Current organization slug
 * @returns {string} Signed JWT access token
 */
function generateAccessToken(user) {
  const payload = {
    sub: user.id,
    email: user.email,
  };

  if (user.organizationId) {
    payload.orgId = user.organizationId;
  }
  if (user.role) {
    payload.role = user.role;
  }
  if (user.orgName) {
    payload.orgName = user.orgName;
  }
  if (user.orgSlug) {
    payload.orgSlug = user.orgSlug;
  }

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL,
  });
}

/**
 * Generate a random refresh token string.
 * @returns {string} Random refresh token
 */
function generateRefreshToken() {
  return require('crypto').randomBytes(64).toString('hex');
}

/**
 * Verify an access token and return its payload.
 * @param {string} token - JWT access token
 * @returns {Object|null} Decoded payload or null
 */
function verifyAccessToken(token) {
  try {
    return jwt.verify(token, env.JWT_ACCESS_SECRET);
  } catch (_err) {
    return null;
  }
}

/**
 * Create and store a refresh token for a user.
 * @param {string} userId - User UUID
 * @returns {Promise<string>} Refresh token string
 */
async function issueRefreshToken(userId) {
  const token = generateRefreshToken();
  const expiresAt = new Date(
    Date.now() + parseMs(env.JWT_REFRESH_TTL)
  );
  await createRefreshToken(userId, token, expiresAt);
  return token;
}

/**
 * Verify a refresh token and return its record.
 * @param {string} token - Refresh token string
 * @returns {Promise<Object|null>} Refresh token record or null
 */
async function verifyRefreshToken(token) {
  const record = await findRefreshToken(token);
  if (!record) return null;
  if (record.revoked_at) return null;
  if (new Date(record.expires_at) < new Date()) return null;
  return record;
}

/**
 * Revoke a refresh token.
 * @param {string} token - Refresh token string
 * @returns {Promise<void>}
 */
async function revokeToken(token) {
  await revokeRefreshToken(token);
}

/**
 * Parse a TTL string like "15m" or "7d" into milliseconds.
 * @param {string} ttl - TTL string
 * @returns {number} Milliseconds
 */
function parseMs(ttl) {
  const match = ttl.match(/^(\d+)([smhd])$/);
  if (!match) return 86400000; // default 1 day
  const value = parseInt(match[1], 10);
  const unit = match[2];
  const multipliers = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  return value * (multipliers[unit] || 86400000);
}

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  issueRefreshToken,
  verifyRefreshToken,
  revokeToken,
};
