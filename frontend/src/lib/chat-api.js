/**
 * Conversation API client for M4.5 (Chat UI Integration).
 *
 * Wraps the existing M4.4 conversation/message endpoints. All requests are
 * org/user-scoped server-side by the JWT; the client never sends org/user ids.
 * Authentication reuses the in-memory token (never localStorage).
 */

import api from "./api";

const DEFAULT_LIMIT = 20;

/**
 * Normalize an unknown axios/fetch error into a safe, user-facing message.
 * Never leaks stack traces or raw server internals.
 * @param {unknown} err
 * @returns {string}
 */
export function getErrorMessage(err, fallback = "Something went wrong. Please try again.") {
  if (!err) return fallback;
  const response = err.response;
  const data = response?.data;
  if (data && typeof data === "object") {
    const msg = data.error?.message || data.message;
    if (typeof msg === "string" && msg.length > 0) return msg;
  }
  if (typeof err.message === "string" && err.message.length > 0 && !/^fetch/i.test(err.message)) {
    return err.message;
  }
  return fallback;
}

/**
 * Detect an authentication/session-expired failure.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isAuthError(err) {
  const status = err?.response?.status;
  if (status === 401 || status === 403) return true;
  // Network-level responses from our fetch stream wrapper may carry a code.
  if (err?.code === "UNAUTHORIZED" || err?.code === "SESSION_EXPIRED") return true;
  return false;
}

/**
 * List the current user's conversations (cursor-paginated, newest first).
 * @param {Object} [params]
 * @param {number} [params.limit]
 * @param {string} [params.cursor]
 * @returns {Promise<{conversations: Array, nextCursor: string|null, hasMore: boolean}>}
 */
export async function listConversations({ limit = DEFAULT_LIMIT, cursor } = {}) {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (cursor) params.set("cursor", cursor);

  const response = await api.get(`/conversations?${params.toString()}`);
  const { data, meta } = response.data || {};
  return {
    conversations: Array.isArray(data) ? data : [],
    nextCursor: meta?.pagination?.cursor ?? null,
    hasMore: Boolean(meta?.pagination?.hasMore),
  };
}

/**
 * Create a new conversation.
 * @param {string|null} [title]
 * @returns {Promise<Object>} Created conversation DTO
 */
export async function createConversation(title) {
  const response = await api.post("/conversations", { title: title || undefined });
  return response.data?.data;
}

/**
 * Fetch a single conversation.
 * @param {string} conversationId
 * @returns {Promise<Object>} Conversation DTO
 */
export async function getConversation(conversationId) {
  const response = await api.get(`/conversations/${conversationId}`);
  return response.data?.data;
}

/**
 * Fetch a page of messages for a conversation (chronological).
 * @param {string} conversationId
 * @param {Object} [params]
 * @param {number} [params.limit]
 * @param {string} [params.cursor]
 * @returns {Promise<{messages: Array, nextCursor: string|null, hasMore: boolean}>}
 */
export async function getMessages(conversationId, { limit = 50, cursor } = {}) {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (cursor) params.set("cursor", cursor);

  const response = await api.get(`/conversations/${conversationId}/messages?${params.toString()}`);
  const { data, meta } = response.data || {};
  return {
    messages: Array.isArray(data) ? data : [],
    nextCursor: meta?.pagination?.cursor ?? null,
    hasMore: Boolean(meta?.pagination?.hasMore),
  };
}

/**
 * Rename a conversation.
 * @param {string} conversationId
 * @param {string} title
 * @returns {Promise<Object>} Updated conversation DTO
 */
export async function updateConversationTitle(conversationId, title) {
  const response = await api.patch(`/conversations/${conversationId}`, { title });
  return response.data?.data;
}

/**
 * Soft-delete a conversation.
 * @param {string} conversationId
 * @returns {Promise<void>}
 */
export async function deleteConversation(conversationId) {
  await api.delete(`/conversations/${conversationId}`);
}

export default {
  listConversations,
  createConversation,
  getConversation,
  getMessages,
  updateConversationTitle,
  deleteConversation,
};