/**
 * Email verification token data access layer.
 * Tokens are single-use, time-limited, and scoped to a user.
 */

const { query } = require('../config/db');

/**
 * Create a new email verification token for a user.
 * Revokes any existing unused tokens for the same user first.
 * @param {string} userId - User UUID
 * @param {Date} expiresAt - Expiration date
 * @returns {Promise<Object>} Created token record
 */
async function createEmailVerificationToken(userId, expiresAt) {
  // Invalidate any existing unused tokens for this user
  await query(
    `UPDATE email_verification_tokens
     SET used_at = now()
     WHERE user_id = $1 AND used_at IS NULL`,
    [userId]
  );

  const token = require('crypto').randomBytes(32).toString('hex');
  const sql = `
    INSERT INTO email_verification_tokens (user_id, token, expires_at)
    VALUES ($1, $2, $3)
    RETURNING id, user_id, token, expires_at, created_at
  `;
  const res = await query(sql, [userId, token, expiresAt]);
  return res.rows[0];
}

/**
 * Find an unused, non-expired email verification token by token string.
 * @param {string} token - Verification token string
 * @returns {Promise<Object|null>} Token record or null
 */
async function findEmailVerificationToken(token) {
  const sql = `
    SELECT id, user_id, token, expires_at, used_at, created_at
    FROM email_verification_tokens
    WHERE token = $1 AND used_at IS NULL
      AND expires_at > now()
  `;
  const res = await query(sql, [token]);
  return res.rows[0] || null;
}

/**
 * Mark an email verification token as used.
 * @param {string} token - Verification token string
 * @returns {Promise<void>}
 */
async function markEmailVerificationTokenUsed(token) {
  const sql = `
    UPDATE email_verification_tokens
    SET used_at = now()
    WHERE token = $1 AND used_at IS NULL
  `;
  await query(sql, [token]);
}

/**
 * Delete expired email verification tokens.
 * @returns {Promise<void>}
 */
async function deleteExpiredEmailVerificationTokens() {
  const sql = `
    DELETE FROM email_verification_tokens
    WHERE expires_at <= now() OR used_at IS NOT NULL
  `;
  await query(sql);
}

module.exports = {
  createEmailVerificationToken,
  findEmailVerificationToken,
  markEmailVerificationTokenUsed,
  deleteExpiredEmailVerificationTokens,
};
