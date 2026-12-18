/**
 * M4.4 Chat Persistence Integration Tests (M4.3 /api/chat/stream -> persistence).
 *
 * Runs the REAL streamChatController + conversationService.persistTurn against
 * an in-memory fake Postgres, with RAG sub-services and OpenAI mocked.
 *
 * Covers:
 * - new conversation: auto-title (deterministic, no extra LLM call) + atomic
 *   user/assistant/sources insert
 * - existing conversation: title preserved, updated_at touched, no new conv
 * - no persistence on LLM/stream failure or client disconnect (no done, no rows)
 * - persistence failure surfaced (persisted:false + persistenceError, not silent)
 * - rollback on assistant-insert failure (no partial rows)
 * - no duplicate inserts for a single turn
 * - sources come from contextBuilder, never the client
 * - empty-evidence path persists both messages with null sources
 *
 * All external dependencies are mocked; live PostgreSQL/OpenAI unverified.
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

jest.mock('../../src/services/retrievalService', () => ({
  retrieve: jest.fn(),
  searchChunks: jest.fn(),
  generateQueryEmbedding: jest.fn(),
  validateQuery: jest.fn(),
  validateTopK: jest.fn(),
  DEFAULT_TOP_K: 5,
  MAX_TOP_K: 20,
  EXPECTED_DIMENSIONS: 1536,
}), { virtual: true });

jest.mock('../../src/services/contextBuilder', () => ({
  buildContext: jest.fn(),
  buildMinimalContext: jest.fn(),
  validateChunk: jest.fn(),
  deduplicateChunks: jest.fn(),
  estimateTokens: jest.fn(),
  MAX_CONTEXT_TOKENS: 4000,
  DEFAULT_CITATION_PREFIX: 'S',
}), { virtual: true });

jest.mock('../../src/prompts/ragPrompt', () => ({
  SYSTEM_PROMPT: 'System prompt for testing',
  USER_PROMPT_TEMPLATE: 'Evidence context:\n{context}\n\nQuestion: {question}\n\nAnswer using only the evidence above.',
  buildUserPrompt: jest.fn(),
  getSystemPrompt: jest.fn(),
  buildMessages: jest.fn(),
  validatePromptComponents: jest.fn(),
}), { virtual: true });

jest.mock('../../src/services/openaiClient', () => ({
  openai: {
    chat: {
      completions: {
        create: jest.fn(),
      },
    },
  },
  EMBEDDING_MODEL: 'text-embedding-3-small',
  CHAT_MODEL: 'gpt-4o-mini',
  EXPECTED_DIMENSIONS: 1536,
}), { virtual: true });

const { createFakeDb } = require('../helpers/fakeDb');
const db = require('../../src/config/db');
const { retrieve } = require('../../src/services/retrievalService');
const { buildContext } = require('../../src/services/contextBuilder');
const { buildMessages } = require('../../src/prompts/ragPrompt');
const { openai } = require('../../src/services/openaiClient');
const { streamChatController } = require('../../src/controllers/chatController');
const { deriveTitle } = require('../../src/services/conversationService');

const ORG_ID = '660e8400-e29b-41d4-a716-446655440000';
const USER_ID = '770e8400-e29b-41d4-a716-446655440000';

const SOURCES = [
  {
    citationId: '[S1]',
    documentId: 'doc-1',
    documentTitle: 'Policy Doc',
    chunkId: 'chunk-1',
    pageNumber: 1,
    relevantExcerpt: '$100',
  },
  {
    citationId: '[S2]',
    documentId: 'doc-2',
    documentTitle: 'Other Doc',
    chunkId: 'chunk-2',
    pageNumber: 2,
    relevantExcerpt: 'Other content',
  },
];

function createMockRes() {
  const handlers = {};
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    writeHead: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
    on: jest.fn((event, handler) => {
      handlers[event] = handler;
    }),
    off: jest.fn(),
    writableEnded: false,
    _emit: (event) => {
      if (handlers[event]) handlers[event]();
    },
  };
}

function createMockReq(body = {}) {
  return {
    body: { question: 'What is the policy?', ...body },
    user: { id: USER_ID, organizationId: ORG_ID, role: 'member' },
    requestId: 'test-request-id',
    destroyed: false,
    socket: { destroyed: false },
    on: jest.fn(),
    off: jest.fn(),
  };
}

/** Parse SSE "event/data" frames written to the mock response. */
function parseEvents(writeMock) {
  const raw = writeMock.mock.calls.map((c) => String(c[0])).join('');
  const events = [];
  const blocks = raw.split('\n\n');
  for (const block of blocks) {
    const eventMatch = block.match(/^event: (\S+)$/m);
    const dataMatch = block.match(/^data: (.*)$/m);
    if (eventMatch && dataMatch) {
      let data = null;
      try {
        data = JSON.parse(dataMatch[1]);
      } catch (_err) {
        data = dataMatch[1];
      }
      events.push({ event: eventMatch[1], data });
    }
  }
  return events;
}

function doneEvent(events) {
  return events.find((e) => e.event === 'done');
}

function errorEvents(events) {
  return events.filter((e) => e.event === 'error');
}

function streamChunks(texts) {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < texts.length; i += 1) {
        yield {
          choices: [{ delta: { content: texts[i] }, finish_reason: i === texts.length - 1 ? 'stop' : null }],
        };
      }
    },
  };
}

/**
 * Build a transactional client that delegates to the fake but can be made to
 * fail on the assistant message insert (to exercise rollback).
 */
function makeClient(fake, { failOnAssistantInsert = false } = {}) {
  const inner = fake.getClient();
  let messageInserts = 0;
  return {
    async query(sql, params) {
      const upper = sql.trim().toUpperCase();
      if (upper === 'BEGIN' || upper === 'COMMIT' || upper === 'ROLLBACK') {
        return inner.query(sql, params);
      }
      if (upper.includes('INSERT INTO MESSAGES')) {
        messageInserts += 1;
        if (failOnAssistantInsert && params && params[1] === 'assistant') {
          throw new Error('simulated assistant insert failure');
        }
      }
      return inner.query(sql, params);
    },
    release() {},
  };
}

function setupRag({ chunks = [], answerTexts = ['The answer is [S1] and [S2].'] } = {}) {
  retrieve.mockResolvedValue(chunks);
  buildContext.mockReturnValue({
    context: '[S1] $100 [S2] other',
    sources: SOURCES,
    totalTokens: 20,
    truncated: false,
  });
  buildMessages.mockReturnValue([]);
  if (chunks.length > 0) {
    openai.chat.completions.create.mockResolvedValue(streamChunks(answerTexts));
  }
}

let fake;

beforeEach(() => {
  fake = createFakeDb();
  db.query.mockImplementation(fake.query);
  db.getClient.mockImplementation(fake.getClient);
  jest.clearAllMocks();
});

describe('M4.4 chat persistence (via /api/chat/stream)', () => {
  describe('new conversation', () => {
    test('persists user+assistant+sources atomically with deterministic auto-title', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      const done = doneEvent(events);
      expect(done).toBeTruthy();
      expect(done.data.persisted).toBe(true);
      expect(done.data.emptyEvidence).toBe(false);
      expect(done.data.conversationId).toBeTruthy();

      const convs = fake.tables.conversations;
      expect(convs).toHaveLength(1);
      expect(convs[0].title).toBe(deriveTitle('What is the policy?'));
      expect(convs[0].organization_id).toBe(ORG_ID);
      expect(convs[0].user_id).toBe(USER_ID);

      const msgs = fake.tables.messages;
      expect(msgs).toHaveLength(2);
      expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(msgs[0].content).toBe('What is the policy?');
      expect(msgs[0].sources).toBeNull();
      expect(msgs[1].content).toBe('The answer is [S1] and [S2].');
      // Trusted sources from contextBuilder, persisted on the assistant message.
      expect(msgs[1].sources).toEqual(SOURCES);
      expect(msgs[1].conversation_id).toBe(convs[0].id);
      expect(done.data.conversationId).toBe(convs[0].id);
    });

    test('makes exactly one OpenAI call (no separate title-generation LLM)', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
      const done = doneEvent(parseEvents(res.write));
      expect(done.data.persisted).toBe(true);
      expect(fake.tables.conversations[0].title).toBe(deriveTitle('What is the policy?'));
    });

    test('does not duplicate inserts for a single turn', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(fake.tables.conversations).toHaveLength(1);
      expect(fake.tables.messages).toHaveLength(2);
      expect(doneEvent(parseEvents(res.write)).data.persisted).toBe(true);
    });
  });

  describe('existing conversation', () => {
    test('continues without new conversation, preserves title, touches updated_at', async () => {
      const seeded = fake.seedConversation({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        organization_id: ORG_ID,
        user_id: USER_ID,
        title: 'My manual title',
      });
      // Backdate updated_at so the touch is observable.
      seeded.updated_at = new Date('2020-01-01T00:00:00Z');

      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({
        question: 'Follow up question?',
        conversationId: seeded.id,
      });
      const res = createMockRes();

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      const done = doneEvent(events);
      expect(done.data.persisted).toBe(true);
      expect(done.data.conversationId).toBe(seeded.id);

      expect(fake.tables.conversations).toHaveLength(1);
      expect(fake.tables.conversations[0].title).toBe('My manual title');
      expect(fake.tables.conversations[0].updated_at.getTime()).toBeGreaterThan(
        new Date('2020-01-01T00:00:00Z').getTime()
      );

      expect(fake.tables.messages).toHaveLength(2);
      expect(fake.tables.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(fake.tables.messages[1].content).toBe('The answer is [S1] and [S2].');
      expect(fake.tables.messages[1].sources).toEqual(SOURCES);
    });

    test('returns 404 before streaming when the conversation is not owned', async () => {
      const fakeConv = fake.seedConversation({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        organization_id: ORG_ID,
        user_id: '99999999-9999-4999-8999-999999999999', // other owner
        title: 'Other',
      });

      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({
        question: 'Hi',
        conversationId: fakeConv.id,
      });
      const res = createMockRes();

      await streamChatController(req, res);

      // Non-streaming 404 JSON (before writeHead/SSE).
      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'CONVERSATION_NOT_FOUND' }),
        })
      );
      expect(fake.tables.conversations).toHaveLength(1);
      expect(fake.tables.messages).toHaveLength(0);
    });
  });

  describe('no persistence on failure / disconnect', () => {
    test('does not persist and sends no done when the LLM call fails', async () => {
      retrieve.mockResolvedValue([{ id: 'c1', content: 'x' }]);
      buildContext.mockReturnValue({ context: 'ctx', sources: SOURCES, totalTokens: 5, truncated: false });
      buildMessages.mockReturnValue([]);
      openai.chat.completions.create.mockRejectedValueOnce(new Error('upstream down'));

      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      expect(doneEvent(events)).toBeFalsy();
      expect(errorEvents(events).length).toBeGreaterThan(0);
      // Nothing persisted (transaction never committed).
      expect(fake.tables.conversations).toHaveLength(0);
      expect(fake.tables.messages).toHaveLength(0);
    });

    test('does not persist when the client disconnects mid-stream', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      // Replace the stream so the client "disconnects" after the first chunk.
      openai.chat.completions.create.mockResolvedValueOnce({
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'partial' }, finish_reason: null }] };
          // Simulate client close -> controller aborts and stops persisting.
          res._emit('close');
          yield { choices: [{ delta: { content: ' more' }, finish_reason: 'stop' }] };
        },
      });

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      expect(doneEvent(events)).toBeFalsy();
      expect(fake.tables.conversations).toHaveLength(0);
      expect(fake.tables.messages).toHaveLength(0);
    });
  });

  describe('persistence failure is surfaced, not silent', () => {
    test('done reports persisted:false + persistenceError when getClient is unavailable', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      db.getClient.mockImplementationOnce(async () => null);

      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      const done = doneEvent(parseEvents(res.write));
      expect(done).toBeTruthy();
      expect(done.data.persisted).toBe(false);
      expect(done.data.persistenceError).toBe('PERSISTENCE_FAILED');
      expect(fake.tables.conversations).toHaveLength(0);
      expect(fake.tables.messages).toHaveLength(0);
    });

    test('rolls back and reports persisted:false when the assistant insert fails', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      db.getClient.mockImplementationOnce(() => makeClient(fake, { failOnAssistantInsert: true }));

      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      const done = doneEvent(parseEvents(res.write));
      expect(done).toBeTruthy();
      expect(done.data.persisted).toBe(false);
      expect(done.data.persistenceError).toBe('PERSISTENCE_FAILED');
      // Rollback: no conversation and no messages committed.
      expect(fake.tables.conversations).toHaveLength(0);
      expect(fake.tables.messages).toHaveLength(0);
    });
  });

  describe('source provenance', () => {
    test('persists contextBuilder sources, not any client-supplied sources', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({
        question: 'What is the policy?',
        // Client attempts to inject attacker-controlled sources; ignored.
        sources: [{ citationId: '[S99]', documentId: 'evil', documentTitle: 'Evil' }],
      });
      const res = createMockRes();

      await streamChatController(req, res);

      const done = doneEvent(parseEvents(res.write));
      expect(done.data.persisted).toBe(true);

      const assistant = fake.tables.messages.find((m) => m.role === 'assistant');
      expect(assistant.sources).toEqual(SOURCES);
      expect(assistant.sources).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ citationId: '[S99]' })])
      );
    });
  });

  describe('empty evidence', () => {
    test('persists both messages with null sources and completes', async () => {
      retrieve.mockResolvedValue([]);

      const req = createMockReq({ question: 'Unknown topic?' });
      const res = createMockRes();

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      const done = doneEvent(events);
      expect(done).toBeTruthy();
      expect(done.data.emptyEvidence).toBe(true);
      expect(done.data.persisted).toBe(true);
      expect(fake.tables.conversations).toHaveLength(1);
      expect(fake.tables.messages).toHaveLength(2);
      expect(fake.tables.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(fake.tables.messages[0].sources).toBeNull();
      expect(fake.tables.messages[1].sources).toBeNull();
      expect(fake.tables.messages[1].content).toBe(
        'The available documents do not contain enough information to answer this question.'
      );
    });
  });
});