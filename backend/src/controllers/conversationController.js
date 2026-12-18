/**
 * Conversation controllers.
 *
 * All routes are authenticated and scoped to the JWT's organization/user.
 * Client-supplied organization/user IDs are never trusted.
 */

const conversationService = require('../services/conversationService');

/**
 * Serialize a conversation row (snake_case DB) to the API DTO (camelCase).
 * @param {Object} c - Conversation row
 * @returns {Object} DTO
 */
function toConversationDto(c) {
  return {
    id: c.id,
    title: c.title,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

/**
 * Serialize a message row to the API DTO.
 * @param {Object} m - Message row (sources already parsed from JSONB by pg)
 * @returns {Object} DTO
 */
function toMessageDto(m) {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    sources: m.sources,
    createdAt: m.created_at,
  };
}

/**
 * POST /api/conversations
 * Create a new conversation. Optional title; defaults to null (auto-titled on
 * the first chat message).
 */
async function createController(req, res, next) {
  try {
    const { title } = req.body;
    const conversation = await conversationService.createConversation({
      organizationId: req.user.organizationId,
      userId: req.user.id,
      title: title || null,
    });
    res.status(201).json({
      data: toConversationDto(conversation),
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/conversations
 * List the authenticated user's conversations within the organization.
 */
async function listController(req, res, next) {
  try {
    const { limit, cursor } = req.query;
    const result = await conversationService.listConversations({
      organizationId: req.user.organizationId,
      userId: req.user.id,
      limit,
      cursor,
    });
    res.status(200).json({
      data: result.conversations.map(toConversationDto),
      meta: {
        requestId: req.requestId,
        pagination: {
          cursor: result.nextCursor,
          hasMore: result.hasMore,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/conversations/:conversationId
 * Fetch a single conversation (ownership + organization scoped).
 */
async function getController(req, res, next) {
  try {
    const conversation = await conversationService.getConversation({
      conversationId: req.params.conversationId,
      organizationId: req.user.organizationId,
      userId: req.user.id,
    });
    res.status(200).json({
      data: toConversationDto(conversation),
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/conversations/:conversationId/messages
 * Fetch a paginated, chronologically ordered message list for a conversation.
 */
async function getMessagesController(req, res, next) {
  try {
    const { limit, cursor } = req.query;
    const result = await conversationService.getMessages({
      conversationId: req.params.conversationId,
      organizationId: req.user.organizationId,
      userId: req.user.id,
      limit,
      cursor,
    });
    res.status(200).json({
      data: result.messages.map(toMessageDto),
      meta: {
        requestId: req.requestId,
        pagination: {
          cursor: result.nextCursor,
          hasMore: result.hasMore,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/conversations/:conversationId
 * Update the conversation title (ownership scoped).
 */
async function updateController(req, res, next) {
  try {
    const { title } = req.body;
    const conversation = await conversationService.updateConversationTitle({
      conversationId: req.params.conversationId,
      organizationId: req.user.organizationId,
      userId: req.user.id,
      title,
    });
    res.status(200).json({
      data: toConversationDto(conversation),
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/conversations/:conversationId
 * Soft-delete a conversation (ownership scoped).
 */
async function deleteController(req, res, next) {
  try {
    await conversationService.deleteConversation({
      conversationId: req.params.conversationId,
      organizationId: req.user.organizationId,
      userId: req.user.id,
    });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createController,
  listController,
  getController,
  getMessagesController,
  updateController,
  deleteController,
  toConversationDto,
  toMessageDto,
};