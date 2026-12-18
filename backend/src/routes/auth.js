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
  meController,
} = require('../controllers/authController');
const { authenticate } = require('../middleware/auth');
const { authRateLimit } = require('../middleware/rateLimiter');
const { validateBody } = require('../middleware/validation');

const router = Router();

// Validation schemas
const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  organizationName: z.string().min(1).max(255),
  organizationSlug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Public routes (rate limited)
router.post('/register', authRateLimit, validateBody(registerSchema), registerController);
router.post('/login', authRateLimit, validateBody(loginSchema), loginController);

// Refresh token route
router.post('/refresh', authRateLimit, refreshController);

// Protected routes
router.post('/logout', authenticate, logoutController);
router.get('/me', authenticate, meController);

module.exports = router;
