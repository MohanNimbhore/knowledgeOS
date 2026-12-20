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
const {
  createEmailVerificationToken,
  findEmailVerificationToken,
  markEmailVerificationTokenUsed,
} = require('../models/emailVerification');
const { sendVerificationEmail } = require('../services/emailService');
const { getClient } = require('../config/db');
const { env } = require('../config/env');
const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');
const { getUserRole } = require('../models/organization');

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

    // Create email verification token (email is NOT auto-verified)
    const verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
    const verificationToken = await createEmailVerificationToken(
      user.id,
      verificationExpiresAt
    );

    // Send verification email (non-blocking - don't fail registration if email fails)
    const verificationUrl = env.EMAIL_VERIFICATION_URL || 'http://localhost:3000';
    sendVerificationEmail(user.email, verificationToken.token, verificationUrl)
      .catch((err) => {
        logger.warn('Failed to send verification email after registration', {
          userId: user.id,
          error: err.message,
        });
      });

    // Generate tokens (outside transaction)
    const accessToken = generateAccessToken({
      id: user.id,
      email: user.email,
      organizationId: organization.id,
      role: 'owner',
      orgName: organization.name,
      orgSlug: organization.slug,
      emailVerified: false,
    });
    const refreshToken = await issueRefreshToken(user.id, organization.id);

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        emailVerified: false,
      },
      organization: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      },
      accessToken,
      refreshToken,
      emailVerificationRequired: true,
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
  const currentOrg = orgs.length === 1 ? orgs[0] : null;

  // Generate tokens (no org context when multiple orgs require explicit selection)
  const accessToken = generateAccessToken({
    id: user.id,
    email: user.email,
    organizationId: currentOrg ? currentOrg.id : null,
    role: currentOrg ? currentOrg.role : null,
    orgName: currentOrg ? currentOrg.name : null,
    orgSlug: currentOrg ? currentOrg.slug : null,
  });
  const refreshToken = await issueRefreshToken(user.id, currentOrg ? currentOrg.id : null);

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
    requiresOrganizationSelection: orgs.length > 1,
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

  // Determine the selected organization from the refresh token record,
  // then verify membership is still active.
  const selectedOrgId = record.selected_organization_id || null;
  let currentOrg = null;

  if (selectedOrgId) {
    const role = await getUserRole(user.id, selectedOrgId);
    if (role) {
      const orgs = await getUserOrganizations(user.id);
      currentOrg = orgs.find((o) => o.id === selectedOrgId) || null;
    }
  }

  // If no valid selected org, fall back to single-org auto-selection only.
  // Multiple orgs require explicit selection (organization: null).
  if (!currentOrg) {
    const orgs = await getUserOrganizations(user.id);
    currentOrg = orgs.length === 1 ? orgs[0] : null;
  }

  // Issue new tokens with the verified organization context (rotation)
  const accessToken = generateAccessToken({
    id: user.id,
    email: user.email,
    organizationId: currentOrg ? currentOrg.id : null,
    role: currentOrg ? currentOrg.role : null,
    orgName: currentOrg ? currentOrg.name : null,
    orgSlug: currentOrg ? currentOrg.slug : null,
  });
  const newRefreshToken = await issueRefreshToken(user.id, currentOrg ? currentOrg.id : null);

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
    requiresOrganizationSelection: currentOrg === null && (await getUserOrganizations(user.id)).length > 1,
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

/**
 * Select/switch the active organization for the authenticated user.
 * Verifies membership through a current database lookup, reissues the access
 * token with the new organization context, and rotates the refresh token.
 * @param {string} userId - Authenticated user UUID
 * @param {string} organizationId - Target organization UUID
 * @param {string|null} [oldRefreshToken] - Current refresh token to revoke (rotation)
 * @returns {Promise<Object>} New tokens and organization info
 */
async function selectOrganization(userId, organizationId, oldRefreshToken = null) {
  // Verify the user is an active member of the target organization
  const role = await getUserRole(userId, organizationId);
  if (!role) {
    throw new AppError('Not a member of this organization', 403, 'NOT_MEMBER');
  }

  const orgs = await getUserOrganizations(userId);
  const organization = orgs.find((o) => o.id === organizationId);
  if (!organization) {
    throw new AppError('Organization not found', 404, 'ORGANIZATION_NOT_FOUND');
  }

  const user = await findUserById(userId);
  if (!user) {
    throw new AppError('User not found', 401, 'INVALID_USER');
  }

  // Rotate the refresh token: revoke old, issue new with selected org context
  if (oldRefreshToken) {
    await revokeToken(oldRefreshToken);
  }
  const newRefreshToken = await issueRefreshToken(userId, organization.id);

  // Issue new access token with the selected organization context
  const accessToken = generateAccessToken({
    id: userId,
    email: user.email,
    organizationId: organization.id,
    role: organization.role,
    orgName: organization.name,
    orgSlug: organization.slug,
  });

  return {
    user: {
      id: userId,
      email: user.email,
    },
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      role: organization.role,
    },
    accessToken,
    refreshToken: newRefreshToken,
  };
}

/**
 * Verify a user's email using a verification token.
 * @param {string} token - Verification token string
 * @returns {Promise<{userId: string, email: string}>} Verified user info
 */
async function verifyEmail(token) {
  const record = await findEmailVerificationToken(token);
  if (!record) {
    throw new AppError('Invalid or expired verification token', 400, 'INVALID_VERIFICATION_TOKEN');
  }

  // Mark token as used
  await markEmailVerificationTokenUsed(token);

  // Update user's email_verified status
  const { query } = require('../config/db');
  await query(
    'UPDATE users SET email_verified = true WHERE id = $1 AND email_verified = false',
    [record.user_id]
  );

  return {
    userId: record.user_id,
    email: '', // email not returned for security - client already knows it
  };
}

/**
 * Resend an email verification token for a user.
 * @param {string} email - User email address
 * @returns {Promise<{sent: boolean}>} Send result
 */
async function resendVerificationEmail(email) {
  const user = await findUserByEmail(email);
  if (!user) {
    // Don't reveal whether the email exists
    return { sent: false };
  }

  if (user.email_verified) {
    throw new AppError('Email already verified', 400, 'EMAIL_ALREADY_VERIFIED');
  }

  const verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  const verificationToken = await createEmailVerificationToken(
    user.id,
    verificationExpiresAt
  );

  const verificationUrl = env.EMAIL_VERIFICATION_URL || 'http://localhost:3000';
  const result = await sendVerificationEmail(user.email, verificationToken.token, verificationUrl);

  return { sent: result.sent };
}

module.exports = {
  register,
  login,
  refresh,
  logout,
  selectOrganization,
  verifyEmail,
  resendVerificationEmail,
};
