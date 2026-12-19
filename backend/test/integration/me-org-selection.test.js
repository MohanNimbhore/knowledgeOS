/**
 * Regression tests for registration-to-organization-selection flow.
 *
 * Verifies that GET /api/auth/me returns the organization's name and slug
 * so the frontend org-select page can display and select the organization
 * after registration (preventing duplicate organization creation).
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

const jwt = require('jsonwebtoken');
const { env } = require('../../src/config/env');
const express = require('express');
const authRouter = require('../../src/routes/auth');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { requestIdMiddleware } = require('../../src/middleware/requestId');

const app = express();
app.use(express.json());
app.use(requestIdMiddleware);
app.use('/api/auth', authRouter);
app.use(errorHandler);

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

function makeToken(payload = {}) {
  return jwt.sign(
    { sub: 'user-1', email: 'test@example.com', ...payload },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' }
  );
}

async function apiGet(path, token) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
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

describe('GET /api/auth/me (registration-to-org-selection regression)', () => {
  test('returns organization with name and slug when JWT has orgName and orgSlug', async () => {
    const token = makeToken({
      orgId: 'org-1',
      role: 'owner',
      orgName: 'Nexora Technologies',
      orgSlug: 'nexora',
    });

    const res = await apiGet('/api/auth/me', token);

    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: 'user-1', email: 'test@example.com' });
    expect(res.body.data.organization).toMatchObject({
      id: 'org-1',
      name: 'Nexora Technologies',
      slug: 'nexora',
      role: 'owner',
    });
  });

  test('returns organization with null name/slug when JWT lacks them', async () => {
    const token = makeToken({
      orgId: 'org-1',
      role: 'owner',
    });

    const res = await apiGet('/api/auth/me', token);

    expect(res.status).toBe(200);
    expect(res.body.data.organization).toMatchObject({
      id: 'org-1',
      name: null,
      slug: null,
      role: 'owner',
    });
  });

  test('returns null organization when no orgId in JWT', async () => {
    const token = makeToken({});

    const res = await apiGet('/api/auth/me', token);

    expect(res.status).toBe(200);
    expect(res.body.data.organization).toBeNull();
  });

  test('returns 401 without authorization header', async () => {
    const res = await apiGet('/api/auth/me', null);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  test('returns 401 with invalid token', async () => {
    const res = await apiGet('/api/auth/me', 'invalid-token');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});
