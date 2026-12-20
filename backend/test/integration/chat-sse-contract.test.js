/**
 * M4.3 SSE API Contract Tests
 *
 * Documents and verifies the ACTUAL approved SSE contract:
 *   POST /api/chat/stream
 *   Auth: Bearer access token; organization/userId from JWT (never body)
 *   Body: { question (required, 1-2000), topK (optional 1-20, default 5), conversationId (optional UUID) }
 *   Response: text/event-stream with events: token, sources, done, error
 *
 * Preserves the working POST implementation (ADR-015). The draft
 * GET /api/v1/rag/chat/stream/query-param design is NOT adopted.
 *
 * All external dependencies are mocked; live OpenAI/PostgreSQL unverified.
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

const ORG_ID = '660e8400-e29b-41d4-a716-446655440000';
const USER_ID = '770e8400-e29b-41d4-a716-446655440000';
const CONV_ID = '880e8400-e29b-41d4-a716-446655440001';

const SOURCES = [
  {
    citationId: '[S1]',
    documentId: 'doc-1',
    documentTitle: 'Policy Doc',
    chunkId: 'chunk-1',
    pageNumber: 1,
    relevantExcerpt: '$100',
  },
];

function createMockRes() {
  const handlers = {};
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    writeHead: jest.fn(),
    setHeader: jest.fn(),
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

function setupRag({ chunks = [], answer = 'The answer is [S1].' } = {}) {
  retrieve.mockResolvedValue(chunks);
  buildContext.mockReturnValue({
    context: '[S1] evidence',
    sources: SOURCES,
    totalTokens: 10,
    truncated: false,
  });
  buildMessages.mockReturnValue([]);
  if (chunks.length > 0) {
    openai.chat.completions.create.mockResolvedValue(streamChunks([answer]));
  }
}

let fake;

beforeEach(() => {
  fake = createFakeDb();
  db.query.mockImplementation(fake.query);
  db.getClient.mockImplementation(fake.getClient);
  jest.clearAllMocks();
});

describe('M4.3 SSE API contract', () => {
  describe('request validation (before streaming, JSON responses)', () => {
    test('missing question returns 400 INVALID_QUESTION without SSE headers', async () => {
      const req = createMockReq({ question: '' });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_QUESTION' }),
        })
      );
    });

    test('oversized question returns 400 QUESTION_TOO_LONG', async () => {
      const req = createMockReq({ question: 'x'.repeat(2001) });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'QUESTION_TOO_LONG' }),
        })
      );
    });

    test('invalid topK returns 400', async () => {
      const req = createMockReq({ question: 'q', topK: 0 });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalled();
      expect(res.json.mock.calls[0][0].error.code).toBe('INVALID_TOP_K');
    });

    test('no organization in JWT returns 403 NO_ORGANIZATION', async () => {
      const req = createMockReq({ question: 'q' });
      req.user = { id: USER_ID, organizationId: null, role: 'member' };
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'NO_ORGANIZATION' }),
        })
      );
    });
  });

  describe('successful stream (contract)', () => {
    test('emits sources -> token -> done in order with valid payloads', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }], answer: 'The answer is [S1].' });
      const req = createMockReq({ question: 'What is the policy?' });
      const res = createMockRes();

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      const types = events.map((e) => e.event);

      // Contract: token, sources, done in order (error absent on success)
      expect(types).toContain('token');
      expect(types).toContain('sources');
      expect(types).toContain('done');
      expect(types).not.toContain('error');

      // Contract order: sources (sent first so client can display them),
      // then token(s), then done. (Per chatController: sources emitted before streaming.)
      const sourcesIdx = types.indexOf('sources');
      const tokenIdx = types.indexOf('token');
      const doneIdx = types.indexOf('done');
      expect(sourcesIdx).toBeGreaterThanOrEqual(0);
      expect(tokenIdx).toBeGreaterThan(sourcesIdx);
      expect(doneIdx).toBeGreaterThan(tokenIdx);

      // token event carries incremental text
      const tokenEvents = events.filter((e) => e.event === 'token');
      expect(tokenEvents.length).toBeGreaterThan(0);
      expect(typeof tokenEvents[0].data.text).toBe('string');

      // sources event carries the structured source array
      const sourcesEvent = events.find((e) => e.event === 'sources');
      expect(Array.isArray(sourcesEvent.data.sources)).toBe(true);
      expect(sourcesEvent.data.sources.length).toBe(SOURCES.length);
      expect(sourcesEvent.data.sources[0]).toEqual(
        expect.objectContaining({ documentId: SOURCES[0].documentId, chunkId: SOURCES[0].chunkId })
      );

      // done event reports persisted + conversationId
      const done = events.find((e) => e.event === 'done');
      expect(done.data.persisted).toBe(true);
      expect(done.data.conversationId).toBeTruthy();
    });

    test('sets text/event-stream content type via writeHead', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'q' });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).toHaveBeenCalled();
      const [statusCode, headers] = res.writeHead.mock.calls[0];
      expect(statusCode).toBe(200);
      expect(headers['Content-Type']).toContain('text/event-stream');
      expect(headers['Cache-Control']).toContain('no-cache');
    });
  });

  describe('error handling during streaming (SSE error event)', () => {
    test('LLM failure emits error event and no done; nothing persisted', async () => {
      retrieve.mockResolvedValue([{ id: 'c1', content: 'x' }]);
      buildContext.mockReturnValue({ context: 'ctx', sources: SOURCES, totalTokens: 5, truncated: false });
      buildMessages.mockReturnValue([]);
      openai.chat.completions.create.mockRejectedValueOnce(new Error('upstream down'));

      const req = createMockReq({ question: 'q' });
      const res = createMockRes();

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      const errorEvent = events.find((e) => e.event === 'error');
      expect(errorEvent).toBeTruthy();
      expect(errorEvent.data.code).toBe('LLM_ERROR');
      expect(events.find((e) => e.event === 'done')).toBeFalsy();
      expect(fake.tables.conversations).toHaveLength(0);
      expect(fake.tables.messages).toHaveLength(0);
    });
  });

  describe('ownership / tenant isolation', () => {
    test('invalid conversationId returns 404 JSON before streaming (no SSE)', async () => {
      // No conversation seeded -> getConversation returns null
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'q', conversationId: CONV_ID });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'CONVERSATION_NOT_FOUND' }),
        })
      );
      expect(fake.tables.messages).toHaveLength(0);
    });

    test('conversation owned by another user returns 404 before streaming', async () => {
      fake.seedConversation({
        id: CONV_ID,
        organization_id: ORG_ID,
        user_id: '99999999-9999-4999-8999-999999999999', // other owner
        title: 'Other',
      });
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'q', conversationId: CONV_ID });
      const res = createMockRes();

      await streamChatController(req, res);

      expect(res.writeHead).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'CONVERSATION_NOT_FOUND' }),
        })
      );
      expect(fake.tables.messages).toHaveLength(0);
    });
  });

  describe('client disconnect / abort', () => {
    test('client close mid-stream aborts upstream and does not persist', async () => {
      setupRag({ chunks: [{ id: 'c1', content: 'x' }] });
      const req = createMockReq({ question: 'q' });
      const res = createMockRes();

      openai.chat.completions.create.mockResolvedValueOnce({
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'partial' }, finish_reason: null }] };
          res._emit('close');
          yield { choices: [{ delta: { content: ' more' }, finish_reason: 'stop' }] };
        },
      });

      await streamChatController(req, res);

      const events = parseEvents(res.write);
      expect(events.find((e) => e.event === 'done')).toBeFalsy();
      expect(fake.tables.conversations).toHaveLength(0);
      expect(fake.tables.messages).toHaveLength(0);
    });
  });
});
