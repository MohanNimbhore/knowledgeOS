/**
 * Authentication business logic service.
 */

const { createUser, findUserByEmail, findUserById } = require('../models/user');
const {
  createOrganization,
  addMember,
  getUserOrganizations,
} = require('../models/organization');
const { hashPassword, comparePassword } = require('../services/passwordService');
const {
  generateAccessToken,
  issueRefreshToken,
  verifyRefreshToken,
  revokeToken,
} = require('../services/tokenService');
const { getClient } = require('../config/db');
const { env } = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

/**
 * Register a new user and create their first organization.
 * @param {Object} data - Registration data
 * @param {string} data.email - User email
 * @param {string} data.password - Plaintext password
 * @param {string} data.firstName - User first name
 * @param {string} data.lastName - User last name
 * @param {string} data.organizationName - Organization name
 * @param {string} data.organizationSlug - Organization slug
 * @returns {Promise<Object>} Auth result with user, tokens
 */
async function register(data) {
  const { email, password, firstName, lastName, organizationName, organizationSlug } = data;

  const client = await getClient();
  await client.query('BEGIN');
  try {
    // Check for existing user
    const existing = await findUserByEmail(email);
    if (existing) {
      await client.query('ROLLBACK');
      client.release();
      throw new AppError('Email already registered', 409, 'EMAIL_ALREADY_EXISTS');
    }

    // Hash password
    const passwordHash = await hashPassword(password);

    // Create user
    const user = await createUser(email, passwordHash, firstName, lastName, client);

    // Create organization
    const organization = await createOrganization(
      organizationName,
      organizationSlug,
      user.id,
      client
    );

    // Add user as owner member
    await addMember(organization.id, user.id, 'owner', client);

    await client.query('COMMIT');
    client.release();

    // Generate tokens (outside transaction)
    const accessToken = generateAccessToken({
      id: user.id,
      email: user.email,
      organizationId: organization.id,
      role: 'owner',
      orgName: organization.name,
      orgSlug: organization.slug,
    });
    const refreshToken = await issueRefreshToken(user.id);

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
      },
      organization: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      },
      accessToken,
      refreshToken,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    client.release();
    throw err;
  }
}

/**
 * Authenticate a user with email and password.
 * @param {Object} data - Login data
 * @param {string} data.email - User email
 * @param {string} data.password - Plaintext password
 * @returns {Promise<Object>} Auth result with user, tokens
 */
async function login(data) {
  const { email, password } = data;

  // Find user
  const user = await findUserByEmail(email);
  if (!user) {
    throw new AppError('Invalid credentials', 401, 'INVALID_CREDENTIALS');
  }

  // Compare password
  const isMatch = await comparePassword(password, user.password_hash);
  if (!isMatch) {
    throw new AppError('Invalid credentials', 401, 'INVALID_CREDENTIALS');
  }

  // Get user's organizations to set current org
  const orgs = await getUserOrganizations(user.id);
  const currentOrg = orgs[0] || null;

  // Generate tokens
  const accessToken = generateAccessToken({
    id: user.id,
    email: user.email,
    organizationId: currentOrg ? currentOrg.id : null,
    role: currentOrg ? currentOrg.role : null,
    orgName: currentOrg ? currentOrg.name : null,
    orgSlug: currentOrg ? currentOrg.slug : null,
  });
  const refreshToken = await issueRefreshToken(user.id);

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
    },
    organization: currentOrg
      ? {
          id: currentOrg.id,
          name: currentOrg.name,
          slug: currentOrg.slug,
          role: currentOrg.role,
        }
      : null,
    accessToken,
    refreshToken,
  };
}

/**
 * Refresh an access token using a refresh token.
 * @param {string} refreshToken - Refresh token string
 * @returns {Promise<Object>} New access and refresh tokens
 */
async function refresh(refreshToken) {
  // Verify refresh token
  const record = await verifyRefreshToken(refreshToken);
  if (!record) {
    throw new AppError('Invalid or expired refresh token', 401, 'INVALID_REFRESH_TOKEN');
  }

  // Revoke old refresh token (rotation)
  await revokeToken(refreshToken);

  // Find user
  const user = await findUserById(record.user_id);
  if (!user) {
    throw new AppError('User not found', 401, 'INVALID_REFRESH_TOKEN');
  }

  // Get user's current org
  const orgs = await getUserOrganizations(user.id);
  const currentOrg = orgs[0] || null;

  // Issue new tokens
  const accessToken = generateAccessToken({
    id: user.id,
    email: user.email,
    organizationId: currentOrg ? currentOrg.id : null,
    role: currentOrg ? currentOrg.role : null,
    orgName: currentOrg ? currentOrg.name : null,
    orgSlug: currentOrg ? currentOrg.slug : null,
  });
  const newRefreshToken = await issueRefreshToken(user.id);

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
    },
    organization: currentOrg
      ? {
          id: currentOrg.id,
          name: currentOrg.name,
          slug: currentOrg.slug,
          role: currentOrg.role,
        }
      : null,
    accessToken,
    refreshToken: newRefreshToken,
  };
}

/**
 * Logout a user by revoking their refresh token.
 * @param {string} refreshToken - Refresh token string
 * @returns {Promise<void>}
 */
async function logout(refreshToken) {
  if (refreshToken) {
    await revokeToken(refreshToken);
  }
}

module.exports = {
  register,
  login,
  refresh,
  logout,
};
