/**
 * In-memory fake PostgreSQL helper for integration tests.
 *
 * Implements the subset of SQL used by the conversation model/service and the
 * M4.3 chat persistence path, with real semantics: soft deletes, ownership
 * scoping, stable ordering, keyset pagination, and transactional
 * BEGIN/COMMIT/ROLLBACK (snapshot/restore) for persistTurn.
 *
 * This is a TEST DOUBLE. It is not a PostgreSQL instance and does not prove
 * live schema behavior. Live DB verification remains unverified.
 */

function createFakeDb() {
  const tables = { conversations: [], messages: [], message_sources: [] };
  let counter = 1;

  const uuid = () => `11111111-1111-4111-8111-${String(counter++).padStart(12, '0')}`;
  const now = () => new Date();

  function parseSources(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch (_err) {
        return value;
      }
    }
    return value;
  }

  /**
   * Apply a single non-transaction statement against the in-memory tables.
   * @returns {Promise<{rows: Array, rowCount: number}>}
   */
  async function run(sql, params = []) {
    const s = sql.toLowerCase();

    if (s.includes('insert into conversations')) {
      const [organizationId, userId, title, metadata] = params;
      const row = {
        id: uuid(),
        organization_id: organizationId,
        user_id: userId,
        title: title ?? null,
        metadata: metadata ?? {},
        created_at: now(),
        updated_at: now(),
        deleted_at: null,
      };
      tables.conversations.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes('insert into messages')) {
      const [conversationId, role, content, sources] = params;
      const row = {
        id: uuid(),
        conversation_id: conversationId,
        role,
        content,
        sources: parseSources(sources),
        created_at: now(),
      };
      tables.messages.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes('from conversations') && s.includes('where id = $1')) {
      // getConversationById (single, ownership + org scoped, not deleted)
      const [id, organizationId, userId] = params;
      const row = tables.conversations.find(
        (c) =>
          c.id === id &&
          c.organization_id === organizationId &&
          c.user_id === userId &&
          c.deleted_at === null
      );
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    if (s.includes('from conversations') && s.includes('order by updated_at desc')) {
      // listConversations (keyset pagination on (updated_at, id))
      let rows = tables.conversations.filter(
        (c) =>
          c.organization_id === params[0] &&
          c.user_id === params[1] &&
          c.deleted_at === null
      );
      if (params.length >= 5 && params[2] instanceof Date) {
        const sortValue = params[2];
        const id = params[3];
        rows = rows.filter(
          (c) =>
            c.updated_at < sortValue ||
            (c.updated_at.getTime() === sortValue.getTime() && c.id < id)
        );
      }
      rows.sort(
        (a, b) =>
          b.updated_at - a.updated_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
      const limitPlusOne = params[params.length - 1];
      const page = rows.slice(0, limitPlusOne);
      return { rows: page, rowCount: page.length };
    }

    if (s.includes('update conversations') && s.includes('set title')) {
      const [title, id, organizationId, userId] = params;
      const row = tables.conversations.find(
        (c) =>
          c.id === id &&
          c.organization_id === organizationId &&
          c.user_id === userId &&
          c.deleted_at === null
      );
      if (!row) return { rows: [], rowCount: 0 };
      row.title = title;
      row.updated_at = now();
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes('update conversations') && s.includes('deleted_at = now')) {
      // Soft delete
      const [id, organizationId, userId] = params;
      const row = tables.conversations.find(
        (c) =>
          c.id === id &&
          c.organization_id === organizationId &&
          c.user_id === userId &&
          c.deleted_at === null
      );
      if (!row) return { rows: [], rowCount: 0 };
      row.deleted_at = now();
      row.updated_at = now();
      return { rows: [{ id: row.id }], rowCount: 1 };
    }

    if (s.includes('update conversations') && s.includes('set updated_at')) {
      // Touch updated_at (persistTurn for existing conversations)
      const [id] = params;
      const row = tables.conversations.find((c) => c.id === id);
      if (row) row.updated_at = now();
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (s.includes('insert into message_sources')) {
      const [messageId, documentId, documentChunkId] = params;
      const existing = tables.message_sources.find(
        (ms) => ms.message_id === messageId && ms.document_chunk_id === documentChunkId
      );
      if (existing) return { rows: [], rowCount: 0 }; // ON CONFLICT DO NOTHING
      const row = {
        id: uuid(),
        message_id: messageId,
        document_id: documentId,
        document_chunk_id: documentChunkId,
        relevance_score: null,
        created_at: now(),
      };
      tables.message_sources.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes('from message_sources') && s.includes('inner join messages')) {
      // getMessageSources (ownership via conversation join)
      const [conversationId, organizationId, userId] = params;
      const conv = tables.conversations.find(
        (c) =>
          c.id === conversationId &&
          c.organization_id === organizationId &&
          c.user_id === userId &&
          c.deleted_at === null
      );
      if (!conv) return { rows: [], rowCount: 0 };
      const rows = tables.message_sources
        .filter((ms) => {
          const msg = tables.messages.find((m) => m.id === ms.message_id);
          return msg && msg.conversation_id === conversationId;
        })
        .map((ms) => ({
          ...ms,
          document_title: `Doc ${ms.document_id}`,
        }));
      return { rows, rowCount: rows.length };
    }

    if (s.includes('from messages') && s.includes('inner join conversations')) {
      // getMessages (ownership via join, keyset on (created_at, id))
      const [conversationId, organizationId, userId] = params;
      const conv = tables.conversations.find(
        (c) =>
          c.id === conversationId &&
          c.organization_id === organizationId &&
          c.user_id === userId &&
          c.deleted_at === null
      );
      if (!conv) return { rows: [], rowCount: 0 };
      let rows = tables.messages.filter((m) => m.conversation_id === conversationId);
      if (params.length >= 6 && params[3] instanceof Date) {
        const sortValue = params[3];
        const id = params[4];
        rows = rows.filter(
          (m) =>
            m.created_at > sortValue ||
            (m.created_at.getTime() === sortValue.getTime() && m.id > id)
        );
      }
      rows.sort(
        (a, b) =>
          a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
      const limitPlusOne = params[params.length - 1];
      const page = rows.slice(0, limitPlusOne);
      return { rows: page, rowCount: page.length };
    }

    return { rows: [], rowCount: 0 };
  }

  function clone() {
    return {
      conversations: tables.conversations.map((c) => ({ ...c })),
      messages: tables.messages.map((m) => ({ ...m })),
      message_sources: tables.message_sources.map((ms) => ({ ...ms })),
    };
  }

  function restore(snapshot) {
    tables.conversations = snapshot.conversations.map((c) => ({ ...c }));
    tables.messages = snapshot.messages.map((m) => ({ ...m }));
    tables.message_sources = snapshot.message_sources.map((ms) => ({ ...ms }));
  }

  const api = {
    tables,
    /** Top-level query (model CRUD). */
    async query(sql, params) {
      return run(sql, params);
    },
    /** Transactional client for persistTurn (BEGIN/COMMIT/ROLLBACK snapshot). */
    getClient() {
      let snapshot = null;
      return {
        async query(sql, params) {
          const upper = sql.trim().toUpperCase();
          if (upper === 'BEGIN') {
            snapshot = clone();
            return { rows: [], rowCount: 0 };
          }
          if (upper === 'COMMIT') {
            snapshot = null;
            return { rows: [], rowCount: 0 };
          }
          if (upper === 'ROLLBACK') {
            if (snapshot) restore(snapshot);
            snapshot = null;
            return { rows: [], rowCount: 0 };
          }
          return run(sql, params);
        },
        release() {},
      };
    },
    reset() {
      tables.conversations = [];
      tables.messages = [];
      tables.message_sources = [];
      counter = 1;
    },
    /** Convenience: seed a conversation and return it. */
    seedConversation(overrides = {}) {
      const row = {
        id: overrides.id || uuid(),
        organization_id: overrides.organization_id || 'org-1',
        user_id: overrides.user_id || 'user-1',
        title: overrides.title ?? 'Seeded',
        metadata: {},
        created_at: overrides.created_at || now(),
        updated_at: overrides.updated_at || now(),
        deleted_at: overrides.deleted_at ?? null,
      };
      tables.conversations.push(row);
      return row;
    },
    /** Convenience: seed a message and return it. */
    seedMessage(overrides = {}) {
      const row = {
        id: overrides.id || uuid(),
        conversation_id: overrides.conversation_id || 'conv-1',
        role: overrides.role || 'user',
        content: overrides.content || '',
        sources: overrides.sources ?? null,
        created_at: overrides.created_at || now(),
      };
      tables.messages.push(row);
      return row;
    },
  };

  return api;
}

module.exports = { createFakeDb };