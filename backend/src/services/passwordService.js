/**
 * Password hashing service using bcrypt.
 */

const bcrypt = require('bcryptjs');
const { env } = require('../config/env');

const saltRounds = parseInt(env.BCRYPT_SALT_ROUNDS, 10);

/**
 * Hash a plaintext password.
 * @param {string} password - Plaintext password
 * @returns {Promise<string>} Bcrypt hash
 */
async function hashPassword(password) {
  return bcrypt.hash(password, saltRounds);
}

/**
 * Compare a plaintext password with a bcrypt hash.
 * @param {string} plainPassword - Plaintext password
 * @param {string} hash - Bcrypt hash
 * @returns {Promise<boolean>} True if password matches
 */
async function comparePassword(plainPassword, hash) {
  return bcrypt.compare(plainPassword, hash);
}

module.exports = {
  hashPassword,
  comparePassword,
};
