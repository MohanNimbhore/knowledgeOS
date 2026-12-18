/**
 * Organization routes.
 */

const Router = require('express').Router;
const { z } = require('zod');
const {
  createOrganizationController,
  listOrganizationsController,
  switchOrganizationController,
  getMembersController,
} = require('../controllers/organizationController');
const { authenticate } = require('../middleware/auth');
const { requireRole, requireMembership } = require('../middleware/rbac');
const { validateBody } = require('../middleware/validation');

const router = Router();

// Validation schemas
const createOrgSchema = z.object({
  name: z.string().min(1).max(255),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
});

// All organization routes require authentication
router.use(authenticate);

// Create organization - any authenticated user
router.post('/', validateBody(createOrgSchema), createOrganizationController);

// List user's organizations
router.get('/', listOrganizationsController);

// Switch active organization
router.post('/:id/switch', switchOrganizationController);

// Get organization members - any member can view
router.get('/:id/members', requireMembership, getMembersController);

module.exports = router;
