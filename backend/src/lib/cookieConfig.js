/**
 * Cookie configuration helper.
 * Provides consistent cookie options across all auth endpoints.
 * Supports cross-origin deployment via environment variables.
 */

const { env } = require('../config/env');

/**
 * Build cookie options for refresh token and CSRF tokens.
 * @param {Object} [overrides] - Per-call overrides
 * @returns {Object} Cookie options object
 */
function getCookieOptions(overrides = {}) {
  const isSecure = env.COOKIE_SECURE === 'true' || env.NODE_ENV === 'production';
  const sameSite = env.COOKIE_SAMESITE;

  // SameSite=None requires Secure=true
  const effectiveSameSite = sameSite === 'none' && !isSecure ? 'lax' : sameSite;

  return {
    httpOnly: true,
    secure: isSecure,
    sameSite: effectiveSameSite,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    ...overrides,
  };
}

/**
 * Build cookie options for CSRF token (non-HttpOnly so JS can read it).
 * @param {Object} [overrides] - Per-call overrides
 * @returns {Object} Cookie options object
 */
function getCsrfCookieOptions(overrides = {}) {
  const isSecure = env.COOKIE_SECURE === 'true' || env.NODE_ENV === 'production';
  const sameSite = env.COOKIE_SAMESITE;
  const effectiveSameSite = sameSite === 'none' && !isSecure ? 'lax' : sameSite;

  return {
    httpOnly: false,
    secure: isSecure,
    sameSite: effectiveSameSite,
    path: '/',
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    ...overrides,
  };
}

module.exports = {
  getCookieOptions,
  getCsrfCookieOptions,
};
