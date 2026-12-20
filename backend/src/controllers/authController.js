/**
 * Authentication controllers.
 */

const {
  register,
  login,
  refresh: refreshAuth,
  logout,
  selectOrganization,
  verifyEmail,
  resendVerificationEmail,
} = require('../services/authService');
const { revokeAccessToken, parseMs } = require('../services/tokenService');
const { env } = require('../config/env');
const { getCookieOptions, getCsrfCookieOptions } = require('../lib/cookieConfig');

/**
 * POST /api/auth/register
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function registerController(req, res, next) {
  try {
    const result = await register(req.body);

    // Set refresh token as HttpOnly cookie
    res.cookie('refreshToken', result.refreshToken, getCookieOptions());

    // Don't send refresh token in response body
    const { refreshToken: _rt, ...response } = result;

    res.status(201).json({
      data: response,
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/login
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function loginController(req, res, next) {
  try {
    const result = await login(req.body);

    // Set refresh token as HttpOnly cookie
    res.cookie('refreshToken', result.refreshToken, getCookieOptions());

    const { refreshToken: _rt, ...response } = result;

    res.status(200).json({
      data: response,
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/refresh
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function refreshController(req, res, next) {
  try {
    const refreshToken = req.cookies.refreshToken;

    if (!refreshToken) {
      return res.status(401).json({
        error: { code: 'MISSING_REFRESH_TOKEN', message: 'Refresh token not provided' },
      });
    }

    const result = await refreshAuth(refreshToken);

    // Set new refresh token as HttpOnly cookie
    res.cookie('refreshToken', result.refreshToken, getCookieOptions());

    const { refreshToken: _rt, ...response } = result;

    res.status(200).json({
      data: response,
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    // Clear cookie on error
    res.clearCookie('refreshToken', { path: '/' });
    next(err);
  }
}

/**
 * POST /api/auth/logout
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function logoutController(req, res, next) {
  try {
    const refreshToken = req.cookies.refreshToken;

    await logout(refreshToken);

    // Revoke the current access token (JTI from JWT claims)
    if (req.user && req.user.jti) {
      await revokeAccessToken(req.user.jti, parseMs(env.JWT_ACCESS_TTL));
    }

    // Clear cookie
    res.clearCookie('refreshToken', getCookieOptions());

    res.status(200).json({
      data: { message: 'Logged out successfully' },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/auth/me
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function meController(req, res, next) {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
    }

    res.status(200).json({
      data: {
        user: {
          id: req.user.id,
          email: req.user.email,
        },
        organization: req.user.organizationId
          ? {
              id: req.user.organizationId,
              name: req.user.orgName,
              slug: req.user.orgSlug,
              role: req.user.role,
            }
          : null,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/select-organization
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function selectOrganizationController(req, res, next) {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
    }

    const { organizationId } = req.body;

    if (!organizationId) {
      return res.status(400).json({
        error: { code: 'MISSING_ORGANIZATION', message: 'organizationId is required' },
      });
    }

    const oldRefreshToken = req.cookies.refreshToken || null;

    const result = await selectOrganization(req.user.id, organizationId, oldRefreshToken);

    // Set new refresh token as HttpOnly cookie
    res.cookie('refreshToken', result.refreshToken, getCookieOptions());

    const { refreshToken: _rt, ...response } = result;

    res.status(200).json({
      data: response,
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/verify-email
 * Verify a user's email using a verification token.
 */
async function verifyEmailController(req, res, next) {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({
        error: { code: 'MISSING_TOKEN', message: 'Verification token is required' },
      });
    }

    const result = await verifyEmail(token);

    res.status(200).json({
      data: { userId: result.userId, emailVerified: true },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/resend-verification-email
 * Resend an email verification token.
 */
async function resendVerificationEmailController(req, res, next) {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        error: { code: 'MISSING_EMAIL', message: 'Email is required' },
      });
    }

    const result = await resendVerificationEmail(email);

    // Always return success to avoid email enumeration
    res.status(200).json({
      data: { sent: result.sent },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  registerController,
  loginController,
  refreshController,
  logoutController,
  selectOrganizationController,
  meController,
  verifyEmailController,
  resendVerificationEmailController,
};
