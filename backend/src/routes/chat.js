/**
 * Chat routes - AI chat streaming endpoint.
 */

const Router = require('express').Router;
const { z } = require('zod');
const { streamChatController } = require('../controllers/chatController');
const { authenticate } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimiter');
const { validateBody } = require('../middleware/validation');

const router = Router();

// Chat request validation schema
// topK accepts number or numeric string for backward compatibility
// Range 1-20 is enforced in controller via parseTopK
const chatStreamSchema = z.object({
  question: z.string().min(1).max(2000),
  topK: z.union([
    z.number().int().min(1).max(20),
    z.string().regex(/^\d+$/).refine((s) => parseInt(s, 10) >= 1 && parseInt(s, 10) <= 20, {
      message: 'topK must be between 1 and 20',
    }),
  ]).optional(),
  // Optional existing conversation to continue (ownership verified server-side).
  // Omitted => a new conversation is created and the turn is persisted.
  conversationId: z.string().uuid().optional(),
});

// All chat routes require authentication
router.use(authenticate);

// Chat streaming endpoint - requires organization membership
// Rate limit: 30 requests per minute per IP (chats are resource-intensive)
const chatRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: 'Too many chat requests, please try again later',
});

router.post('/stream', chatRateLimit, validateBody(chatStreamSchema), streamChatController);

module.exports = router;