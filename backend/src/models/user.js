/**
 * User data access layer.
 */

const { query } = require('../config/db');

/**
 * Create a new user.
 * @param {string} email - User email
 * @param {string} passwordHash - Bcrypt hashed password
 * @param {string} firstName - User first name
 * @param {string} lastName - User last name
 * @returns {Promise<Object>} Created user record
 */
async function createUser(email, passwordHash, firstName, lastName, client) {
  const sql = `
    INSERT INTO users (email, password_hash, first_name, last_name)
    VALUES ($1, $2, $3, $4)
    RETURNING id, email, first_name, last_name, email_verified, created_at
  `;
  const res = client
    ? await client.query(sql, [email, passwordHash, firstName, lastName])
    : await query(sql, [email, passwordHash, firstName, lastName]);
  return res.rows[0];
}

/**
 * Find a user by email.
 * @param {string} email - User email
 * @returns {Promise<Object|null>} User record or null
 */
async function findUserByEmail(email) {
  const sql = `
    SELECT id, email, password_hash, first_name, last_name, email_verified, created_at
    FROM users
    WHERE email = $1 AND deleted_at IS NULL
  `;
  const res = await query(sql, [email]);
  return res.rows[0] || null;
}

/**
 * Find a user by ID.
 * @param {string} id - User UUID
 * @returns {Promise<Object|null>} User record or null
 */
async function findUserById(id) {
  const sql = `
    SELECT id, email, first_name, last_name, email_verified, created_at
    FROM users
    WHERE id = $1 AND deleted_at IS NULL
  `;
  const res = await query(sql, [id]);
  return res.rows[0] || null;
}

module.exports = {
  createUser,
  findUserByEmail,
  findUserById,
};
