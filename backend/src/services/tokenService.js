/**
 * Token service for JWT access tokens and refresh tokens.
 */

const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { createRefreshToken, findRefreshToken, revokeRefreshToken } = require('../models/refreshToken');
const { randomUUID } = require('crypto');

// In-memory access token revocation store (jti -> revoked timestamp).
// Falls back to Redis if configured; otherwise per-process only.
const revokedAccessTokens = new Map();
let redisClient = null;
let redisAvailable = false;

function initRedis() {
  if (!env.REDIS_URL) return false;
  try {
    // eslint-disable-next-line global-require
    const { createClient } = require('ioredis');
    redisClient = createClient(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      retryStrategy: () => null,
    });
    redisClient
      .connect()
      .then(() => {
        redisAvailable = true;
      })
      .catch(() => {
        redisAvailable = false;
        redisClient = null;
      });
    return true;
  } catch (_err) {
    redisClient = null;
    return false;
  }
}

initRedis();

/**
 * Clean up expired entries from the revocation map.
 * @param {number} now - Current timestamp
 */
function cleanupRevoked(now) {
  const ttlMs = parseMs(env.JWT_ACCESS_TTL);
  for (const [jti, revokedAt] of revokedAccessTokens.entries()) {
    if (now - revokedAt > ttlMs) {
      revokedAccessTokens.delete(jti);
    }
  }
}

/**
 * Revoke an access token by its JTI.
 * @param {string} jti - JWT JTI claim
 * @param {number} ttlMs - Token TTL in milliseconds (for cleanup)
 */
async function revokeAccessToken(jti, ttlMs) {
  revokedAccessTokens.set(jti, Date.now());
  cleanupRevoked(Date.now());

  if (redisAvailable && redisClient) {
    try {
      await redisClient.set(`revoked:at:${jti}`, '1', 'PX', ttlMs);
    } catch (_err) {
      // Redis failure: in-memory store is authoritative for this process.
    }
  }
}

/**
 * Check if an access token is revoked by its JTI.
 * @param {string} jti - JWT JTI claim
 * @returns {Promise<boolean>} True if revoked
 */
async function isAccessTokenRevoked(jti) {
  if (!jti) return false;

  if (revokedAccessTokens.has(jti)) return true;

  if (redisAvailable && redisClient) {
    try {
      const val = await redisClient.get(`revoked:at:${jti}`);
      if (val) return true;
    } catch (_err) {
      // Redis failure: fall through to in-memory check.
    }
  }

  return false;
}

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
  const jti = randomUUID();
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
    jwtid: jti,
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
 * @param {string|null} [selectedOrganizationId] - Selected organization UUID
 * @returns {Promise<string>} Refresh token string
 */
async function issueRefreshToken(userId, selectedOrganizationId = null) {
  const token = generateRefreshToken();
  const expiresAt = new Date(
    Date.now() + parseMs(env.JWT_REFRESH_TTL)
  );
  await createRefreshToken(userId, token, expiresAt, selectedOrganizationId);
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
  revokeAccessToken,
  isAccessTokenRevoked,
};
