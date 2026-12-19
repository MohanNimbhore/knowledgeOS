/**
 * Integration tests for C-04 document DELETE authorization and response.
 *
 * The service/model behavior is covered by unit tests; this suite verifies
 * route wiring, membership/role refresh, organization passing, and the
 * existing 204/404/403 response envelopes.
 */

const express = require('express');
const jwt = require('jsonwebtoken');

jest.mock('../../src/config/env', () => ({
  env: {
    JWT_ACCESS_SECRET: 'test-access-secret',
  },
}));

jest.mock('../../src/services/documentService', () => ({
  removeDocumentWithOwnership: jest.fn(),
}));

jest.mock('../../src/models/document', () => ({
  listDocuments: jest.fn(),
  getDocumentById: jest.fn(),
  updateDocument: jest.fn(),
}));

jest.mock('../../src/models/organization', () => ({
  getUserRole: jest.fn(),
}));

const { env } = require('../../src/config/env');
const documentsRouter = require('../../src/routes/documents');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { getUserRole } = require('../../src/models/organization');
const {
  removeDocumentWithOwnership,
} = require('../../src/services/documentService');

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ORG_ID = '33333333-3333-4333-8333-333333333333';

const app = express();
app.use(express.json());
app.use('/api/documents', documentsRouter);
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

function userToken(overrides = {}) {
  return jwt.sign(
    {
      sub: 'user-1',
      email: 'user1@example.com',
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

async function api(path, { method = 'GET', token } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
  });

  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  getUserRole.mockReturnValue('member');
  removeDocumentWithOwnership.mockResolvedValue(true);
});

describe('document DELETE route', () => {
  test('authorized deletion succeeds with 204 and no body', async () => {
    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken(),
    });

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(removeDocumentWithOwnership).toHaveBeenCalledWith(
      DOC_ID,
      ORG_ID,
      'user-1',
      'member'
    );
  });

  test('non-owner deletion is rejected with the existing 404 envelope', async () => {
    removeDocumentWithOwnership.mockResolvedValue(false);

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken(),
    });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: {
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document not found or insufficient permissions',
      },
    });
  });

  test('cross-organization deletion passes the token organization and is rejected', async () => {
    removeDocumentWithOwnership.mockResolvedValue(false);

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken({ orgId: OTHER_ORG_ID }),
    });

    expect(response.status).toBe(404);
    expect(removeDocumentWithOwnership).toHaveBeenCalledWith(
      DOC_ID,
      OTHER_ORG_ID,
      'user-1',
      'member'
    );
  });

  test('nonexistent document returns the existing 404 envelope', async () => {
    removeDocumentWithOwnership.mockResolvedValue(false);

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken(),
    });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('DOCUMENT_NOT_FOUND');
  });

  test('non-members are rejected before the deletion service is called', async () => {
    getUserRole.mockReturnValue(null);

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken(),
    });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('NOT_MEMBER');
    expect(removeDocumentWithOwnership).not.toHaveBeenCalled();
  });

  test('viewers are rejected before the deletion service is called', async () => {
    getUserRole.mockReturnValue('viewer');

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken(),
    });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('INSUFFICIENT_PERMISSIONS');
    expect(removeDocumentWithOwnership).not.toHaveBeenCalled();
  });

  test('does not trust a stale admin token role', async () => {
    getUserRole.mockReturnValue('member');
    removeDocumentWithOwnership.mockResolvedValue(false);

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken({ role: 'admin' }),
    });

    expect(response.status).toBe(404);
    expect(removeDocumentWithOwnership).toHaveBeenCalledWith(
      DOC_ID,
      ORG_ID,
      'user-1',
      'member'
    );
  });

  test('uses the database role instead of a stale token role', async () => {
    getUserRole.mockReturnValue('admin');

    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
      token: userToken({ role: 'member' }),
    });

    expect(response.status).toBe(204);
    expect(removeDocumentWithOwnership).toHaveBeenCalledWith(
      DOC_ID,
      ORG_ID,
      'user-1',
      'admin'
    );
  });

  test('requires user authentication', async () => {
    const response = await api(`/api/documents/${DOC_ID}`, {
      method: 'DELETE',
    });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
    expect(removeDocumentWithOwnership).not.toHaveBeenCalled();
  });
});