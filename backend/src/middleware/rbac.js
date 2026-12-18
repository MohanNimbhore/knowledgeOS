/**
 * Role-based access control middleware.
 */

const { getUserRole } = require('../models/organization');
const { AppError } = require('./errorHandler');

/**
 * Middleware to require a specific role (or any of several roles) in the current organization.
 * @param {string[]} allowedRoles - Array of allowed roles (e.g., ['owner', 'admin'])
 * @returns {Function} Express middleware function
 */
function requireRole(allowedRoles) {
  return async (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401, 'UNAUTHORIZED'));
    }

    const { id: userId, organizationId, role } = req.user;

    if (!organizationId) {
      return next(new AppError('No active organization', 403, 'NO_ORGANIZATION'));
    }

    // Verify the user's actual role in the organization from the database
    const actualRole = await getUserRole(userId, organizationId);

    if (!actualRole) {
      return next(new AppError('Not a member of this organization', 403, 'NOT_MEMBER'));
    }

    if (!allowedRoles.includes(actualRole)) {
      return next(new AppError('Insufficient permissions', 403, 'INSUFFICIENT_PERMISSIONS'));
    }

    // Update req.user with the verified role from DB
    req.user.role = actualRole;

    next();
  };
}

/**
 * Middleware to require organization membership (any role).
 * @returns {Function} Express middleware function
 */
function requireMembership() {
  return requireRole(['owner', 'admin', 'member']);
}

module.exports = {
  requireRole,
  requireMembership,
};
