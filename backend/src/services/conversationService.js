/**
 * Conversation service - business logic for conversations and message persistence.
 *
 * All access is scoped to the authenticated organization and user; caller must
 * pass organizationId/userId derived server-side from the JWT (never the body).
 * Persistence of a full chat turn (user + assistant messages + sources) is atomic
 * so a failed assistant save never leaves partially persisted messages.
 */

const { getClient } = require('../config/db');
const { AppError } = require('../middleware/errorHandler');
const conversationModel = require('../models/conversation');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const TITLE_MAX_LENGTH = 80;

/**
 * Derive a deterministic initial conversation title from the first user question.
 * Trims/collapses whitespace and truncates; no model/LLM call is made.
 * @param {string} question - First user question
 * @returns {string} Derived title
 */
function deriveTitle(question) {
  if (typeof question !== 'string') return 'New conversation';
  const cleaned = question.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New conversation';
  if (cleaned.length <= TITLE_MAX_LENGTH) return cleaned;
  return `${cleaned.slice(0, TITLE_MAX_LENGTH).replace(/\s+\S*$/, '')}...`;
}

/**
 * Normalize and validate a limit value.
 * @param {number|string|undefined} limit
 * @returns {number}
 */
function normalizeLimit(limit) {
  if (limit === undefined || limit === null || limit === '') return DEFAULT_LIMIT;
  const parsed = Number(limit);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  const floored = Math.floor(parsed);
  if (floored < 1) return 1;
  if (floored > MAX_LIMIT) return MAX_LIMIT;
  return floored;
}

/**
 * Create a new conversation.
 * @param {Object} params
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {string} params.userId - Owner user UUID (from auth)
 * @param {string|null} [params.title] - Optional initial title
 * @returns {Promise<Object>} Created conversation record
 */
async function createConversation({ organizationId, userId, title }) {
  return conversationModel.createConversation({
    organizationId,
    userId,
    title: title || null,
  });
}

/**
 * List the authenticated user's conversations within the organization.
 * @param {Object} params
 * @param {string} params.organizationId
 * @param {string} params.userId
 * @param {number|string} [params.limit]
 * @param {string} [params.cursor]
 * @returns {Promise<Object>} { conversations, hasMore, nextCursor }
 */
async function listConversations({ organizationId, userId, limit, cursor }) {
  const normalizedLimit = normalizeLimit(limit);
  return conversationModel.listConversations({
    organizationId,
    userId,
    limit: normalizedLimit,
    cursor,
  });
}

/**
 * Fetch a single conversation with ownership and organization checks.
 * @returns {Promise<Object>} Conversation record
 * @throws {AppError} 404 if not found / not owned / soft-deleted
 */
async function getConversation({ conversationId, organizationId, userId }) {
  const conversation = await conversationModel.getConversationById(
    conversationId,
    organizationId,
    userId
  );
  if (!conversation) {
    throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
  }
  return conversation;
}

/**
 * Fetch messages for a conversation with pagination.
 * Verifies ownership first (404 if not owned), then returns page of messages
 * ordered by (created_at, id) ascending.
 * @returns {Promise<Object>} { messages, hasMore, nextCursor }
 * @throws {AppError} 404 if conversation not owned
 */
async function getMessages({ conversationId, organizationId, userId, limit, cursor }) {
  // Verify ownership/existence before returning any messages (no existence leak).
  const conversation = await conversationModel.getConversationById(
    conversationId,
    organizationId,
    userId
  );
  if (!conversation) {
    throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
  }

  const normalizedLimit = normalizeLimit(limit);
  return conversationModel.getMessages({
    conversationId,
    organizationId,
    userId,
    limit: normalizedLimit,
    cursor,
  });
}

/**
 * Update a conversation title with ownership enforcement.
 * @returns {Promise<Object>} Updated conversation
 * @throws {AppError} 404 if not found / not owned / soft-deleted
 */
async function updateConversationTitle({ conversationId, organizationId, userId, title }) {
  const updated = await conversationModel.updateConversationTitle(
    conversationId,
    organizationId,
    userId,
    title
  );
  if (!updated) {
    throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
  }
  return updated;
}

/**
 * Soft-delete a conversation with ownership enforcement.
 * @returns {Promise<void>}
 * @throws {AppError} 404 if not found / not owned / already deleted
 */
async function deleteConversation({ conversationId, organizationId, userId }) {
  const deleted = await conversationModel.deleteConversation(
    conversationId,
    organizationId,
    userId
  );
  if (!deleted) {
    throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
  }
}

/**
 * Persist a full chat turn atomically: create the conversation (if new), insert
 * the user message, insert the assistant message with trusted source metadata,
 * and touch updated_at — all in a single transaction.
 *
 * - When conversationId is null, a new conversation is created with a
 *   deterministic auto-title derived from the first question (setAutoTitle true).
 * - When conversationId is provided, the title is NEVER modified (preserves any
 *   manual edit); only updated_at is touched.
 * - On any failure the transaction rolls back: no partial user/assistant messages
 *   and no orphan conversation are persisted.
 *
 * @param {Object} params
 * @param {string|null} params.conversationId - Existing conversation UUID or null
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {string} params.userId - Owner user UUID (from auth)
 * @param {string} params.question - User question (already server-validated)
 * @param {string} params.answer - Assistant answer (sanitized, client-visible)
 * @param {Array|null} params.sources - Trusted source metadata from contextBuilder
 * @param {boolean} [params.setAutoTitle] - Auto-title a new conversation from question
 * @returns {Promise<{ conversationId: string, persisted: boolean }>}
 * @throws {AppError} 503 if the database client is unavailable
 */
async function persistTurn({
  conversationId,
  organizationId,
  userId,
  question,
  answer,
  sources,
  setAutoTitle = false,
}) {
  const client = await getClient();
  if (!client) {
    throw new AppError('Database unavailable', 503, 'PERSISTENCE_FAILED');
  }

  try {
    await client.query('BEGIN');

    let resolvedConversationId = conversationId;

    if (!resolvedConversationId) {
      const title = setAutoTitle ? deriveTitle(question) : null;
      const insertConv = await client.query(
        `INSERT INTO conversations (organization_id, user_id, title, metadata)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [organizationId, userId, title, {}]
      );
      resolvedConversationId = insertConv.rows[0].id;
    } else {
      // Existing conversation: touch updated_at but PRESERVE the title.
      await conversationModel.touchConversationUpdatedAtClient(client, resolvedConversationId);
    }

    // Persist the user message (no sources).
    await conversationModel.insertMessageClient(client, {
      conversationId: resolvedConversationId,
      role: 'user',
      content: question,
      sources: null,
    });

    // Persist the assistant message with trusted source metadata only.
    const assistantMessage = await conversationModel.insertMessageClient(client, {
      conversationId: resolvedConversationId,
      role: 'assistant',
      content: answer,
      sources: Array.isArray(sources) && sources.length > 0 ? sources : null,
    });

    // Persist relational source references (message_sources) in the same
    // transaction. JSONB sources on the message remain the API/frontend
    // compatibility shape; relational rows are authoritative for citation
    // integrity and backfill/resilience.
    if (Array.isArray(sources) && sources.length > 0) {
      await conversationModel.insertMessageSourcesClient(client, {
        messageId: assistantMessage.id,
        sources,
      });
    }

    await client.query('COMMIT');

    return { conversationId: resolvedConversationId, persisted: true };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      // Ignore rollback errors; the original error is more useful.
    }
    throw err;
  } finally {
    if (typeof client.release === 'function') {
      client.release();
    }
  }
}

module.exports = {
  deriveTitle,
  normalizeLimit,
  createConversation,
  listConversations,
  getConversation,
  getMessages,
  updateConversationTitle,
  deleteConversation,
  persistTurn,
};