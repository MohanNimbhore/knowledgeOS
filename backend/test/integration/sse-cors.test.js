jest.mock('../../src/config/env', () => ({
  env: {
    NODE_ENV: 'test',
    PORT: '4000',
    DATABASE_URL: 'postgres://test:test@localhost:5432/test',
    REDIS_URL: 'redis://localhost:6379',
    JWT_ACCESS_SECRET: 'test-access-secret',
    JWT_REFRESH_SECRET: 'test-refresh-secret',
    JWT_ACCESS_TTL: '15m',
    JWT_REFRESH_TTL: '7d',
    BCRYPT_SALT_ROUNDS: '12',
    OPENAI_API_KEY: 'test-openai-key',
    OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
    OPENAI_CHAT_MODEL: 'gpt-4o-mini',
    EMBEDDING_DIMENSIONS: '1536',
    EMBEDDING_BATCH_SIZE: '100',
    CHUNK_SIZE_TOKENS: '800',
    CHUNK_OVERLAP_TOKENS: '120',
    RAG_TOP_K: '5',
    BULLMQ_CONCURRENCY: '2',
    BULLMQ_DEFAULT_ATTEMPTS: '3',
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test-access-key-id',
    AWS_SECRET_ACCESS_KEY: 'test-secret-access-key',
    S3_BUCKET: 'knowledgeos-test-bucket',
    S3_PRESIGNED_UPLOAD_EXPIRY: '900',
    S3_PRESIGNED_GET_EXPIRY: '3600',
    FRONTEND_URL: 'http://localhost:3000',
    API_URL: 'http://localhost:4000',
    INTERNAL_SERVICE_TOKEN: 'test-internal-token',
  },
  isDevelopment: false,
  isProduction: false,
}));

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}));

jest.mock('../../src/services/retrievalService', () => ({
  retrieve: jest.fn(),
  searchChunks: jest.fn(),
  generateQueryEmbedding: jest.fn(),
  validateQuery: jest.fn(),
  validateTopK: jest.fn(),
  DEFAULT_TOP_K: 5,
  MAX_TOP_K: 20,
  EXPECTED_DIMENSIONS: 1536,
}));

jest.mock('../../src/services/contextBuilder', () => ({
  buildContext: jest.fn(),
  buildMinimalContext: jest.fn(),
  validateChunk: jest.fn(),
  deduplicateChunks: jest.fn(),
  estimateTokens: jest.fn(),
  MAX_CONTEXT_TOKENS: 4000,
  DEFAULT_CITATION_PREFIX: 'S',
}));

jest.mock('../../src/prompts/ragPrompt', () => ({
  SYSTEM_PROMPT: 'System prompt for testing',
  USER_PROMPT_TEMPLATE: 'Evidence context:\n{context}\n\nQuestion: {question}\n\nAnswer using only the evidence above.',
  buildUserPrompt: jest.fn(),
  getSystemPrompt: jest.fn(),
  buildMessages: jest.fn(),
  validatePromptComponents: jest.fn(),
}));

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
}));

jest.mock('../../src/services/embeddingService', () => ({
  generateBatchEmbeddings: jest.fn(),
  generateEmbeddingsForChunks: jest.fn(),
  validateEmbedding: jest.fn(),
  EMBEDDING_MODEL: 'text-embedding-3-small',
  EXPECTED_DIMENSIONS: 1536,
  DEFAULT_BATCH_SIZE: 100,
}));

jest.mock('../../src/services/documentChunkStorage', () => ({
  storeDocumentChunks: jest.fn(),
  deleteDocumentChunks: jest.fn(),
  getDocumentChunkCount: jest.fn(),
  verifyAllChunksStored: jest.fn(),
  validateEmbedding: jest.fn(),
  EXPECTED_DIMENSIONS: 1536,
}));

jest.mock('../../src/services/conversationService', () => ({
  persistTurn: jest.fn(),
  createConversation: jest.fn(),
  listConversations: jest.fn(),
  getConversation: jest.fn(),
  getMessages: jest.fn(),
  updateConversationTitle: jest.fn(),
  deleteConversation: jest.fn(),
  deriveTitle: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const { env } = require('../../src/config/env');
const app = require('../../src/app');
const { retrieve } = require('../../src/services/retrievalService');
const { persistTurn } = require('../../src/services/conversationService');

const ALLOWED_ORIGIN = env.FRONTEND_URL;
const DISALLOWED_ORIGIN = 'http://evil.example';
const ORG_ID = '660e8400-e29b-41d4-a716-446655440000';
const USER_ID = '770e8400-e29b-41d4-a716-446655440000';

let server;
let baseUrl;

beforeAll(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function authToken(overrides = {}) {
  return jwt.sign(
    {
      sub: USER_ID,
      email: 'user@example.com',
      orgId: ORG_ID,
      role: 'member',
      orgName: 'Org',
      orgSlug: 'org',
      ...overrides,
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' }
  );
}

function headerValues(headers, name) {
  const value = headers.get(name);
  return value ? value.split(',').map((part) => part.trim()) : [];
}

async function chatRequest({
  origin,
  token: tokenValue,
  method = 'POST',
  headers = {},
  body,
} = {}) {
  const requestHeaders = { Accept: 'text/event-stream', ...headers };

  if (origin) requestHeaders.Origin = origin;
  if (tokenValue) requestHeaders.Authorization = `Bearer ${tokenValue}`;
  if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method,
    headers: requestHeaders,
    body:
      method === 'POST' && body !== undefined
        ? JSON.stringify(body)
        : undefined,
  });

  return {
    status: response.status,
    headers: response.headers,
    body: await response.text(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  retrieve.mockResolvedValue([]);
  persistTurn.mockResolvedValue({
    persisted: true,
    conversationId: 'conv-1',
  });
});

describe('C-05 SSE CORS', () => {
  test('allowed origin receives exact ACAO and ACAC and streams SSE', async () => {
    const response = await chatRequest({
      origin: ALLOWED_ORIGIN,
      token: authToken(),
      body: { question: 'Hello' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(headerValues(response.headers, 'access-control-allow-origin')).toEqual([
      ALLOWED_ORIGIN,
    ]);
    expect(response.headers.get('access-control-allow-credentials')).toBe(
      'true'
    );

    expect(response.body).toContain('event: token');
    expect(response.body).toContain('event: sources');
    expect(response.body).toContain('event: done');
    expect(response.body).toContain('"emptyEvidence":true');
  });

  test('disallowed explicit origin receives no permissive CORS headers', async () => {
    const response = await chatRequest({
      origin: DISALLOWED_ORIGIN,
      token: authToken(),
      body: { question: 'Hello' },
    });

    expect(response.status).toBe(200);
    expect(headerValues(response.headers, 'access-control-allow-origin')).toEqual([]);
    expect(headerValues(response.headers, 'access-control-allow-credentials')).toEqual(
      []
    );
    expect(response.headers.get('access-control-allow-origin')).not.toBe('*');
  });

  test('missing origin matches the normal API CORS policy', async () => {
    const sse = await chatRequest({
      token: authToken(),
      body: { question: 'Hello' },
    });
    const normal = await fetch(`${baseUrl}/api/documents`);

    expect(sse.status).toBe(200);
    expect(sse.headers.get('content-type')).toContain('text/event-stream');
    expect(headerValues(sse.headers, 'access-control-allow-origin')).toEqual(
      headerValues(normal.headers, 'access-control-allow-origin')
    );
    expect(headerValues(sse.headers, 'access-control-allow-credentials')).toEqual(
      headerValues(normal.headers, 'access-control-allow-credentials')
    );
  });

  test('allowed preflight includes credentials and allowed headers', async () => {
    const response = await chatRequest({
      origin: ALLOWED_ORIGIN,
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

    expect(response.status).toBe(204);
    expect(headerValues(response.headers, 'access-control-allow-origin')).toEqual([
      ALLOWED_ORIGIN,
    ]);
    expect(response.headers.get('access-control-allow-credentials')).toBe(
      'true'
    );
    expect(response.headers.get('access-control-allow-methods')).toContain(
      'POST'
    );

    const allowHeaders =
      response.headers.get('access-control-allow-headers').toLowerCase();
    expect(allowHeaders).toContain('authorization');
    expect(allowHeaders).toContain('content-type');
  });

  test('disallowed preflight receives no permissive CORS headers', async () => {
    const response = await chatRequest({
      origin: DISALLOWED_ORIGIN,
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

    expect(headerValues(response.headers, 'access-control-allow-origin')).toEqual([]);
    expect(headerValues(response.headers, 'access-control-allow-credentials')).toEqual(
      []
    );
  });

  test('missing or invalid token does not stream SSE', async () => {
    const noToken = await chatRequest({
      origin: ALLOWED_ORIGIN,
      body: { question: 'Hello' },
    });
    expect(noToken.status).toBe(401);
    expect(noToken.headers.get('content-type')).not.toContain(
      'text/event-stream'
    );

    const invalid = await chatRequest({
      origin: ALLOWED_ORIGIN,
      token: 'not-a-jwt',
      body: { question: 'Hello' },
    });
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get('content-type')).not.toContain(
      'text/event-stream'
    );
  });
});