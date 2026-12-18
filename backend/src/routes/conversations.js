/**
 * Conversation routes.
 *
 * All routes require authentication and are scoped to the JWT's organization/user.
 * Organization/user IDs are never taken from the request.
 */

const Router = require('express').Router;
const { z } = require('zod');
const {
  createController,
  listController,
  getController,
  getMessagesController,
  updateController,
  deleteController,
} = require('../controllers/conversationController');
const { authenticate } = require('../middleware/auth');
const { validateBody, validateQuery, validateParams } = require('../middleware/validation');

const router = Router();

// All conversation routes require authentication
router.use(authenticate);

const conversationParamSchema = z.object({
  conversationId: z.string().uuid(),
});

const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
});

const updateConversationSchema = z.object({
  title: z.string().trim().min(1).max(255),
});

const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
});

// Create a conversation
router.post('/', validateBody(createConversationSchema), createController);

// List the user's conversations (org-scoped, cursor-paginated)
router.get('/', validateQuery(paginationQuerySchema), listController);

// List messages for a conversation (chronological, cursor-paginated)
router.get(
  '/:conversationId/messages',
  validateParams(conversationParamSchema),
  validateQuery(paginationQuerySchema),
  getMessagesController
);

// Get a single conversation
router.get(
  '/:conversationId',
  validateParams(conversationParamSchema),
  getController
);

// Update a conversation title
router.patch(
  '/:conversationId',
  validateParams(conversationParamSchema),
  validateBody(updateConversationSchema),
  updateController
);

// Soft-delete a conversation
router.delete(
  '/:conversationId',
  validateParams(conversationParamSchema),
  deleteController
);

module.exports = router;