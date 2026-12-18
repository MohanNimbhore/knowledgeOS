/**
 * M4.4 Conversation API tests (HTTP-level integration).
 *
 * Uses an in-memory fake DB (test double) and a stubbed auth middleware that
 * injects req.user from x-user-id / x-org-id headers. Routes, Zod validation,
 * controllers, service, and model are REAL. Live PostgreSQL is not used.
 *
 * Covered: create/list/get/messages/patch/delete, ownership + org isolation,
 * validation (400/401/404), soft-delete exclusion, ordering, keyset pagination.
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

jest.mock('../../src/middleware/auth', () => ({
  authenticate: (req, res, next) => {
    const userId = req.headers['x-user-id'];
    const organizationId = req.headers['x-org-id'];
    if (!userId || !organizationId) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Missing or invalid authorization header' },
      });
    }
    req.user = { id: userId, organizationId, role: 'member' };
    next();
  },
}), { virtual: true });

const express = require('express');
const db = require('../../src/config/db');
const { createFakeDb } = require('../helpers/fakeDb');
const conversationsRouter = require('../../src/routes/conversations');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { requestIdMiddleware } = require('../../src/middleware/requestId');

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ORG_ID = '44444444-4444-4444-8444-444444444444';

let server;
let baseUrl;
let fake;

const authHeaders = (userId = USER_ID, orgId = ORG_ID) => ({
  'x-user-id': userId,
  'x-org-id': orgId,
});

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware);
  app.use('/api/conversations', conversationsRouter);
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  fake = createFakeDb();
  db.query.mockImplementation(fake.query);
  db.getClient.mockImplementation(fake.getClient);
});

async function api(method, path, { body, userId = USER_ID, orgId = ORG_ID, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...authHeaders(userId, orgId), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_err) {
    json = text;
  }
  return { status: res.status, body: json };
}

describe('M4.4 Conversation API', () => {
  describe('POST /api/conversations', () => {
    test('should create a conversation with a title (201)', async () => {
      const res = await api('POST', '/api/conversations', { body: { title: 'My chat' } });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ title: 'My chat' });
      expect(res.body.data.id).toBeTruthy();
      expect(res.body.data.createdAt).toBeTruthy();
      expect(res.body.data.updatedAt).toBeTruthy();
      expect(res.body.meta.requestId).toBeTruthy();
    });

    test('should create a conversation without a title (null)', async () => {
      const res = await api('POST', '/api/conversations', { body: {} });
      expect(res.status).toBe(201);
      expect(res.body.data.title).toBeNull();
    });

    test('should reject an invalid title (too long) with 400', async () => {
      const res = await api('POST', '/api/conversations', { body: { title: 'x'.repeat(256) } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    test('should require authentication (401 without headers)', async () => {
      const res = await fetch(`${baseUrl}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'x' }),
      });
      expect(res.status).toBe(401);
    });
  });

  describe('GET /api/conversations', () => {
    test('should list only the user conversations in the organization (newest first)', async () => {
      fake.seedConversation({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        organization_id: ORG_ID,
        user_id: USER_ID,
        title: 'Older',
        updated_at: new Date('2026-01-01T00:00:00Z'),
      });
      fake.seedConversation({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        organization_id: ORG_ID,
        user_id: USER_ID,
        title: 'Newer',
        updated_at: new Date('2026-03-01T00:00:00Z'),
      });
      // Other user in same org - excluded
      fake.seedConversation({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        organization_id: ORG_ID,
        user_id: OTHER_USER_ID,
        title: 'Other user',
        updated_at: new Date('2026-05-01T00:00:00Z'),
      });
      // Other org - excluded
      fake.seedConversation({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        organization_id: OTHER_ORG_ID,
        user_id: USER_ID,
        title: 'Other org',
        updated_at: new Date('2026-06-01T00:00:00Z'),
      });
      // Soft-deleted - excluded
      fake.seedConversation({
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        organization_id: ORG_ID,
        user_id: USER_ID,
        title: 'Deleted',
        deleted_at: new Date('2026-02-01T00:00:00Z'),
        updated_at: new Date('2026-02-01T00:00:00Z'),
      });

      const res = await api('GET', '/api/conversations');
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data.map((c) => c.title)).toEqual(['Newer', 'Older']);
      expect(res.body.meta.pagination.hasMore).toBe(false);
    });

    test('should paginate with a cursor and preserve order', async () => {
      for (let i = 0; i < 4; i += 1) {
        fake.seedConversation({
          organization_id: ORG_ID,
          user_id: USER_ID,
          title: `Conv ${i}`,
          updated_at: new Date(Date.UTC(2026, 0, 1 + i)),
        });
      }

      const page1 = await api('GET', '/api/conversations?limit=2');
      expect(page1.status).toBe(200);
      expect(page1.body.data).toHaveLength(2);
      expect(page1.body.meta.pagination.hasMore).toBe(true);
      expect(page1.body.meta.pagination.cursor).toBeTruthy();

      const page2 = await api(
        'GET',
        `/api/conversations?limit=2&cursor=${encodeURIComponent(page1.body.meta.pagination.cursor)}`
      );
      expect(page2.status).toBe(200);
      expect(page2.body.data).toHaveLength(2);
      expect(page2.body.meta.pagination.hasMore).toBe(false);
      expect(page2.body.meta.pagination.cursor).toBeNull();

      const combined = [...page1.body.data, ...page2.body.data];
      expect(combined).toHaveLength(4);
      expect(new Set(combined.map((c) => c.id)).size).toBe(4);
    });

    test('should default limit when not provided', async () => {
      fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'A' });
      fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'B' });
      const res = await api('GET', '/api/conversations');
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeLessThanOrEqual(20);
    });
  });

  describe('GET /api/conversations/:conversationId', () => {
    test('should return a conversation the user owns', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Mine' });
      const res = await api('GET', `/api/conversations/${c.id}`);
      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(c.id);
      expect(res.body.data.title).toBe('Mine');
    });

    test('should return 404 when another user owns the conversation', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Mine' });
      const res = await api('GET', `/api/conversations/${c.id}`, {
        userId: OTHER_USER_ID,
        orgId: ORG_ID,
      });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('CONVERSATION_NOT_FOUND');
    });

    test('should return 404 when the conversation is in another organization', async () => {
      const c = fake.seedConversation({
        organization_id: OTHER_ORG_ID,
        user_id: USER_ID,
        title: 'Other org',
      });
      const res = await api('GET', `/api/conversations/${c.id}`, { orgId: ORG_ID });
      expect(res.status).toBe(404);
    });

    test('should return 404 for a soft-deleted conversation', async () => {
      const c = fake.seedConversation({
        organization_id: ORG_ID,
        user_id: USER_ID,
        title: 'Deleted',
        deleted_at: new Date(),
      });
      const res = await api('GET', `/api/conversations/${c.id}`);
      expect(res.status).toBe(404);
    });

    test('should return 400 for a non-UUID conversation id', async () => {
      const res = await api('GET', '/api/conversations/not-a-uuid');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/conversations/:conversationId/messages', () => {
    test('should return messages in chronological order with sources', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Chat' });
      fake.seedMessage({
        conversation_id: c.id,
        role: 'user',
        content: 'What is the policy?',
        created_at: new Date('2026-01-01T00:00:00Z'),
      });
      fake.seedMessage({
        conversation_id: c.id,
        role: 'assistant',
        content: 'It says $100.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Policy',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: '$100',
          },
        ],
        created_at: new Date('2026-01-01T00:00:01Z'),
      });

      const res = await api('GET', `/api/conversations/${c.id}/messages`);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].role).toBe('user');
      expect(res.body.data[1].role).toBe('assistant');
      expect(res.body.data[1].sources).toBeTruthy();
      expect(res.body.data[1].sources[0].citationId).toBe('[S1]');
      expect(res.body.meta.pagination.hasMore).toBe(false);
    });

    test('should return 404 when the conversation belongs to another user', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Mine' });
      const res = await api('GET', `/api/conversations/${c.id}/messages`, {
        userId: OTHER_USER_ID,
        orgId: ORG_ID,
      });
      expect(res.status).toBe(404);
    });

    test('should paginate messages with a cursor', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Chat' });
      for (let i = 0; i < 3; i += 1) {
        fake.seedMessage({
          conversation_id: c.id,
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `Msg ${i}`,
          created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        });
      }

      const page1 = await api('GET', `/api/conversations/${c.id}/messages?limit=2`);
      expect(page1.body.data).toHaveLength(2);
      expect(page1.body.meta.pagination.hasMore).toBe(true);

      const page2 = await api(
        'GET',
        `/api/conversations/${c.id}/messages?limit=2&cursor=${encodeURIComponent(page1.body.meta.pagination.cursor)}`
      );
      expect(page2.body.data).toHaveLength(1);
      expect(page2.body.meta.pagination.hasMore).toBe(false);
      expect(page2.body.data[0].content).toBe('Msg 2');
    });
  });

  describe('PATCH /api/conversations/:conversationId', () => {
    test('should update the title', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Old' });
      const res = await api('PATCH', `/api/conversations/${c.id}`, { body: { title: 'New title' } });
      expect(res.status).toBe(200);
      expect(res.body.data.title).toBe('New title');
    });

    test('should return 404 when another user owns the conversation', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Mine' });
      const res = await api('PATCH', `/api/conversations/${c.id}`, {
        body: { title: 'Hijack' },
        userId: OTHER_USER_ID,
        orgId: ORG_ID,
      });
      expect(res.status).toBe(404);
    });

    test('should return 400 when title is missing or blank', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID });
      const missing = await api('PATCH', `/api/conversations/${c.id}`, { body: {} });
      expect(missing.status).toBe(400);

      const blank = await api('PATCH', `/api/conversations/${c.id}`, { body: { title: '   ' } });
      expect(blank.status).toBe(400);
    });

    test('should return 400 for a non-UUID conversation id', async () => {
      const res = await api('PATCH', '/api/conversations/bad-id', { body: { title: 'x' } });
      expect(res.status).toBe(400);
    });
  });

  describe('DELETE /api/conversations/:conversationId', () => {
    test('should soft-delete and exclude from subsequent reads (204)', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'To delete' });
      const del = await api('DELETE', `/api/conversations/${c.id}`);
      expect(del.status).toBe(204);

      const after = await api('GET', `/api/conversations/${c.id}`);
      expect(after.status).toBe(404);

      const list = await api('GET', '/api/conversations');
      expect(list.body.data.map((c) => c.id)).not.toContain(c.id);
    });

    test('should return 404 when another user owns the conversation', async () => {
      const c = fake.seedConversation({ organization_id: ORG_ID, user_id: USER_ID, title: 'Mine' });
      const res = await api('DELETE', `/api/conversations/${c.id}`, {
        userId: OTHER_USER_ID,
        orgId: ORG_ID,
      });
      expect(res.status).toBe(404);
    });

    test('should return 400 for a non-UUID conversation id', async () => {
      const res = await api('DELETE', '/api/conversations/bad-id');
      expect(res.status).toBe(400);
    });
  });
});