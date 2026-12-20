/**
 * Refresh token data access layer.
 */

const { query } = require('../config/db');

/**
 * Create a new refresh token.
 * @param {string} userId - User UUID
 * @param {string} token - Refresh token string
 * @param {Date} expiresAt - Expiration date
 * @param {string|null} [selectedOrganizationId] - Selected organization UUID
 * @returns {Promise<Object>} Created refresh token record
 */
async function createRefreshToken(userId, token, expiresAt, selectedOrganizationId = null) {
  const sql = `
    INSERT INTO refresh_tokens (user_id, token, expires_at, selected_organization_id)
    VALUES ($1, $2, $3, $4)
    RETURNING id, user_id, token, expires_at, revoked_at, created_at, selected_organization_id
  `;
  const res = await query(sql, [userId, token, expiresAt, selectedOrganizationId]);
  return res.rows[0];
}

/**
 * Find a refresh token by token string.
 * @param {string} token - Refresh token string
 * @returns {Promise<Object|null>} Refresh token record or null
 */
async function findRefreshToken(token) {
  const sql = `
    SELECT id, user_id, token, expires_at, revoked_at, created_at, selected_organization_id
    FROM refresh_tokens
    WHERE token = $1
  `;
  const res = await query(sql, [token]);
  return res.rows[0] || null;
}

/**
 * Update the selected organization on a refresh token record.
 * @param {string} token - Refresh token string
 * @param {string|null} organizationId - Organization UUID or null to clear
 * @returns {Promise<void>}
 */
async function updateSelectedOrganization(token, organizationId) {
  const sql = `
    UPDATE refresh_tokens
    SET selected_organization_id = $1
    WHERE token = $2 AND revoked_at IS NULL
  `;
  await query(sql, [organizationId, token]);
}

/**
 * Revoke a refresh token.
 * @param {string} token - Refresh token string
 * @returns {Promise<void>}
 */
async function revokeRefreshToken(token) {
  const sql = `
    UPDATE refresh_tokens
    SET revoked_at = now()
    WHERE token = $1 AND revoked_at IS NULL
  `;
  await query(sql, [token]);
}

/**
 * Revoke all refresh tokens for a user.
 * @param {string} userId - User UUID
 * @returns {Promise<void>}
 */
async function revokeAllRefreshTokensForUser(userId) {
  const sql = `
    UPDATE refresh_tokens
    SET revoked_at = now()
    WHERE user_id = $1 AND revoked_at IS NULL
  `;
  await query(sql, [userId]);
}

/**
 * Delete expired refresh tokens.
 * @returns {Promise<void>}
 */
async function deleteExpiredTokens() {
  const sql = `
    DELETE FROM refresh_tokens
    WHERE expires_at < now() OR revoked_at IS NOT NULL
  `;
  await query(sql);
}

module.exports = {
  createRefreshToken,
  findRefreshToken,
  revokeRefreshToken,
  revokeAllRefreshTokensForUser,
  deleteExpiredTokens,
  updateSelectedOrganization,
};
