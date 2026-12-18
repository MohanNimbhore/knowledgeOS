/**
 * Conversation data access layer.
 *
 * All queries are organization- and user-scoped for multi-tenant isolation and
 * use parameterized SQL. Conversations are soft-deleted (deleted_at IS NULL).
 * Pagination uses opaque keyset cursors over (updated_at, id) for conversations
 * and (created_at, id) for messages, giving stable, deterministic ordering.
 */

const { query } = require('../config/db');

const CONVERSATION_COLUMNS =
  'id, organization_id, user_id, title, metadata, created_at, updated_at, deleted_at';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * Encode an opaque keyset cursor from a sort column value and a row id.
 * @param {Date|string} sortValue - updated_at or created_at of the last row
 * @param {string} id - id of the last row
 * @returns {string} Opaque cursor token
 */
function encodeCursor(sortValue, id) {
  const iso = (sortValue instanceof Date ? sortValue : new Date(sortValue)).toISOString();
  return JSON.stringify({ t: iso, id });
}

/**
 * Decode and validate an opaque keyset cursor.
 * @param {string} cursor - Cursor token
 * @returns {{ sortValue: Date, id: string }|null} Parsed cursor or null if invalid
 */
function parseCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0) return null;
  try {
    const parsed = JSON.parse(cursor);
    if (!parsed || typeof parsed.t !== 'string' || typeof parsed.id !== 'string') {
      return null;
    }
    const sortValue = new Date(parsed.t);
    if (Number.isNaN(sortValue.getTime()) || !isUuid(parsed.id)) return null;
    return { sortValue, id: parsed.id };
  } catch (_err) {
    return null;
  }
}

/**
 * Create a new conversation.
 * @param {Object} data - Conversation data
 * @param {string} data.organizationId - Organization UUID (from auth)
 * @param {string} data.userId - Owner user UUID (from auth)
 * @param {string|null} [data.title] - Initial title (may be null)
 * @param {Object} [data.metadata] - Extensible metadata
 * @returns {Promise<Object>} Created conversation record
 */
async function createConversation({ organizationId, userId, title, metadata }) {
  const sql = `
    INSERT INTO conversations (organization_id, user_id, title, metadata)
    VALUES ($1, $2, $3, $4)
    RETURNING ${CONVERSATION_COLUMNS}
  `;
  const res = await query(sql, [
    organizationId,
    userId,
    title || null,
    metadata || {},
  ]);
  return res.rows[0];
}

/**
 * Fetch a conversation by ID with ownership and organization checks.
 * Excludes soft-deleted conversations.
 * @param {string} id - Conversation UUID
 * @param {string} organizationId - Organization UUID (from auth)
 * @param {string} userId - Owner user UUID (from auth)
 * @returns {Promise<Object|null>} Conversation or null
 */
async function getConversationById(id, organizationId, userId) {
  const sql = `
    SELECT ${CONVERSATION_COLUMNS}
    FROM conversations
    WHERE id = $1 AND organization_id = $2 AND user_id = $3 AND deleted_at IS NULL
  `;
  const res = await query(sql, [id, organizationId, userId]);
  return res.rows[0] || null;
}

/**
 * List the user's conversations within the organization, newest first.
 * @param {Object} params - Query parameters
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {string} params.userId - Owner user UUID (from auth)
 * @param {number} params.limit - Max results (1-100)
 * @param {string} [params.cursor] - Opaque keyset cursor
 * @returns {Promise<Object>} { conversations, hasMore, nextCursor }
 */
async function listConversations({ organizationId, userId, limit, cursor }) {
  let sql = `
    SELECT ${CONVERSATION_COLUMNS}
    FROM conversations
    WHERE organization_id = $1 AND user_id = $2 AND deleted_at IS NULL
  `;
  const params = [organizationId, userId];
  let paramIndex = 3;

  const parsedCursor = parseCursor(cursor);
  if (parsedCursor) {
    sql += ` AND (updated_at, id) < (${paramIndex}, ${paramIndex + 1})`;
    params.push(parsedCursor.sortValue, parsedCursor.id);
    paramIndex += 2;
  }

  sql += ` ORDER BY updated_at DESC, id DESC LIMIT $${paramIndex}`;
  params.push(limit + 1); // Fetch one extra to detect hasMore

  const res = await query(sql, params);
  const rows = res.rows;
  const hasMore = rows.length > limit;
  const conversations = hasMore ? rows.slice(0, limit) : rows;
  const last = conversations[conversations.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.updated_at, last.id) : null;

  return { conversations, hasMore, nextCursor };
}

/**
 * Fetch messages for a conversation with stable chronological ordering.
 * The conversation is re-scoped by organization/owner so this is independently
 * safe against cross-tenant/cross-user access (returns empty if not owned).
 * @param {Object} params - Query parameters
 * @param {string} params.conversationId - Conversation UUID
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {string} params.userId - Owner user UUID (from auth)
 * @param {number} params.limit - Max results (1-100)
 * @param {string} [params.cursor] - Opaque keyset cursor
 * @returns {Promise<Object>} { messages, hasMore, nextCursor }
 */
async function getMessages({ conversationId, organizationId, userId, limit, cursor }) {
  let sql = `
    SELECT m.id, m.conversation_id, m.role, m.content, m.sources, m.created_at
    FROM messages m
    INNER JOIN conversations c ON c.id = m.conversation_id
    WHERE m.conversation_id = $1
      AND c.organization_id = $2
      AND c.user_id = $3
      AND c.deleted_at IS NULL
  `;
  const params = [conversationId, organizationId, userId];
  let paramIndex = 4;

  const parsedCursor = parseCursor(cursor);
  if (parsedCursor) {
    sql += ` AND (m.created_at, m.id) > (${paramIndex}, ${paramIndex + 1})`;
    params.push(parsedCursor.sortValue, parsedCursor.id);
    paramIndex += 2;
  }

  sql += ` ORDER BY m.created_at ASC, m.id ASC LIMIT $${paramIndex}`;
  params.push(limit + 1);

  const res = await query(sql, params);
  const rows = res.rows;
  const hasMore = rows.length > limit;
  const messages = hasMore ? rows.slice(0, limit) : rows;
  const last = messages[messages.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.created_at, last.id) : null;

  return { messages, hasMore, nextCursor };
}

/**
 * Update a conversation title with ownership enforcement.
 * @param {string} id - Conversation UUID
 * @param {string} organizationId - Organization UUID (from auth)
 * @param {string} userId - Owner user UUID (from auth)
 * @param {string} title - New title
 * @returns {Promise<Object|null>} Updated conversation or null
 */
async function updateConversationTitle(id, organizationId, userId, title) {
  const sql = `
    UPDATE conversations
    SET title = $1, updated_at = now()
    WHERE id = $2 AND organization_id = $3 AND user_id = $4 AND deleted_at IS NULL
    RETURNING ${CONVERSATION_COLUMNS}
  `;
  const res = await query(sql, [title, id, organizationId, userId]);
  return res.rows[0] || null;
}

/**
 * Soft-delete a conversation with ownership enforcement.
 * @param {string} id - Conversation UUID
 * @param {string} organizationId - Organization UUID (from auth)
 * @param {string} userId - Owner user UUID (from auth)
 * @returns {Promise<boolean>} True if deleted
 */
async function deleteConversation(id, organizationId, userId) {
  const sql = `
    UPDATE conversations
    SET deleted_at = now(), updated_at = now()
    WHERE id = $1 AND organization_id = $2 AND user_id = $3 AND deleted_at IS NULL
    RETURNING id
  `;
  const res = await query(sql, [id, organizationId, userId]);
  return res.rowCount > 0;
}

/**
 * Insert a single message using an existing client (for transactions).
 * @param {import('pg').PoolClient} client - Transaction client
 * @param {Object} data - Message data
 * @param {string} data.conversationId - Conversation UUID
 * @param {'user'|'assistant'} data.role - Message role
 * @param {string} data.content - Message text
 * @param {Object|null} [data.sources] - Source metadata (assistant only)
 * @returns {Promise<Object>} Inserted message record
 */
async function insertMessageClient(client, { conversationId, role, content, sources }) {
  const sql = `
    INSERT INTO messages (conversation_id, role, content, sources)
    VALUES ($1, $2, $3, $4)
    RETURNING id, conversation_id, role, content, sources, created_at
  `;
  const res = await client.query(sql, [
    conversationId,
    role,
    content,
    sources ? JSON.stringify(sources) : null,
  ]);
  return res.rows[0];
}

/**
 * Touch a conversation's updated_at using an existing client (for transactions).
 * @param {import('pg').PoolClient} client - Transaction client
 * @param {string} conversationId - Conversation UUID
 * @returns {Promise<void>}
 */
async function touchConversationUpdatedAtClient(client, conversationId) {
  await client.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [
    conversationId,
  ]);
}

module.exports = {
  createConversation,
  getConversationById,
  listConversations,
  getMessages,
  updateConversationTitle,
  deleteConversation,
  insertMessageClient,
  touchConversationUpdatedAtClient,
  encodeCursor,
  parseCursor,
  isUuid,
};