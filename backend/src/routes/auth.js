/**
 * Authentication routes.
 */

const Router = require('express').Router;
const { z } = require('zod');
const {
  registerController,
  loginController,
  refreshController,
  logoutController,
  selectOrganizationController,
  meController,
  verifyEmailController,
  resendVerificationEmailController,
} = require('../controllers/authController');
const { authenticate } = require('../middleware/auth');
const {
  loginRateLimit,
  registerRateLimit,
  refreshRateLimit,
  trackAuthFailure,
} = require('../middleware/rateLimiter');
const { validateBody } = require('../middleware/validation');
const { setCsrfToken } = require('../middleware/csrf');

const router = Router();

// Validation schemas
const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must not exceed 128 characters')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[0-9]/, 'Password must contain at least one digit')
  .regex(/[^a-zA-Z0-9]/, 'Password must contain at least one special character');

const registerSchema = z.object({
  email: z.string().email(),
  password: passwordSchema,
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  organizationName: z.string().min(1).max(255),
  organizationSlug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Public routes - separate rate limits per action.
// Failed attempts count against brute-force budgets; successes do not.
router.post(
  '/register',
  registerRateLimit,
  trackAuthFailure({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'rl:register:fail' }),
  validateBody(registerSchema),
  setCsrfToken,
  registerController
);
router.post(
  '/login',
  loginRateLimit,
  trackAuthFailure({ windowMs: 15 * 60 * 1000, max: 5, keyPrefix: 'rl:login:fail' }),
  validateBody(loginSchema),
  setCsrfToken,
  loginController
);

// Refresh token route - separate from login/register.
router.post('/refresh', refreshRateLimit, setCsrfToken, refreshController);

// Protected routes
router.post('/logout', authenticate, setCsrfToken, logoutController);
router.post('/select-organization', authenticate, setCsrfToken, selectOrganizationController);
router.get('/me', authenticate, meController);

// Email verification routes
router.post('/verify-email', verifyEmailController);
router.post('/resend-verification-email', resendVerificationEmailController);

module.exports = router;
