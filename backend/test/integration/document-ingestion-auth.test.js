/**
 * Regression tests for C-03 internal ingestion authentication.
 *
 * Verifies internal-only endpoints require the shared service token, user
 * JWTs cannot access them, normal document routes still require user auth,
 * and the browser uses the user-authenticated process endpoint.
 */

const express = require('express');
const jwt = require('jsonwebtoken');

jest.mock('../../src/config/env', () => ({
  env: {
    JWT_ACCESS_SECRET: 'test-access-secret',
    INTERNAL_SERVICE_TOKEN: 'test-internal-token',
  },
}));

jest.mock('../../src/services/documentService', () => ({
  requestIngestion: jest.fn(),
  startIngestionForInternal: jest.fn(),
  markIndexedForInternal: jest.fn(),
  markErrorForInternal: jest.fn(),
}));

jest.mock('../../src/models/document', () => ({
  listDocuments: jest.fn(),
  getDocumentById: jest.fn(),
  updateDocument: jest.fn(),
  deleteDocument: jest.fn(),
  updateStatus: jest.fn(),
  validateStatusTransition: jest.fn(),
}));

jest.mock('../../src/models/organization', () => ({
  getUserRole: jest.fn(),
}));

const { env } = require('../../src/config/env');
const documentsRouter = require('../../src/routes/documents');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { listDocuments } = require('../../src/models/document');
const { getUserRole } = require('../../src/models/organization');
const {
  requestIngestion,
  startIngestionForInternal,
  markIndexedForInternal,
  markErrorForInternal,
} = require('../../src/services/documentService');

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';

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

async function api(path, { method = 'GET', token, internalToken, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (internalToken) {
    headers['x-internal-service-token'] = internalToken;
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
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
  listDocuments.mockResolvedValue({
    documents: [],
    hasMore: false,
    nextCursor: null,
  });
  startIngestionForInternal.mockResolvedValue({ jobId: 'job-1' });
  markIndexedForInternal.mockResolvedValue({ id: DOC_ID, chunk_count: 2 });
  markErrorForInternal.mockResolvedValue({ id: DOC_ID });
  requestIngestion.mockResolvedValue({ jobId: 'job-1' });
});

describe('internal ingestion endpoints', () => {
  test('accepts a valid internal token on /processing', async () => {
    const response = await api('/api/documents/processing', {
      method: 'POST',
      internalToken: env.INTERNAL_SERVICE_TOKEN,
      body: { documentId: DOC_ID, organizationId: ORG_ID },
    });

    expect(response.status).toBe(200);
    expect(startIngestionForInternal).toHaveBeenCalledWith(DOC_ID, ORG_ID);
    expect(response.body.data.jobId).toBe('job-1');
  });

  test('rejects a missing internal token on /processing', async () => {
    const response = await api('/api/documents/processing', {
      method: 'POST',
      body: { documentId: DOC_ID, organizationId: ORG_ID },
    });

    expect(response.status).toBe(401);
    expect(startIngestionForInternal).not.toHaveBeenCalled();
  });

  test('rejects an invalid internal token on /processing', async () => {
    const response = await api('/api/documents/processing', {
      method: 'POST',
      internalToken: 'wrong-token',
      body: { documentId: DOC_ID, organizationId: ORG_ID },
    });

    expect(response.status).toBe(401);
    expect(startIngestionForInternal).not.toHaveBeenCalled();
  });

  test('rejects a user JWT alone on /processing', async () => {
    const response = await api('/api/documents/processing', {
      method: 'POST',
      token: userToken(),
      body: { documentId: DOC_ID, organizationId: ORG_ID },
    });

    expect(response.status).toBe(401);
    expect(startIngestionForInternal).not.toHaveBeenCalled();
  });

  for (const endpoint of ['indexed', 'error']) {
    test(`accepts a valid internal token on /${endpoint}`, async () => {
      const body =
        endpoint === 'indexed'
          ? {
              documentId: DOC_ID,
              organizationId: ORG_ID,
              chunkCount: '2',
            }
          : { documentId: DOC_ID, organizationId: ORG_ID };

      const response = await api(`/api/documents/${endpoint}`, {
        method: 'POST',
        internalToken: env.INTERNAL_SERVICE_TOKEN,
        body,
      });

      expect(response.status).toBe(200);
      if (endpoint === 'indexed') {
        expect(markIndexedForInternal).toHaveBeenCalledWith(
          DOC_ID,
          ORG_ID,
          2
        );
      } else {
        expect(markErrorForInternal).toHaveBeenCalledWith(
          DOC_ID,
          ORG_ID
        );
      }
    });

    test(`rejects a missing internal token on /${endpoint}`, async () => {
      const response = await api(`/api/documents/${endpoint}`, {
        method: 'POST',
        body: { documentId: DOC_ID, organizationId: ORG_ID },
      });

      expect(response.status).toBe(401);
      if (endpoint === 'indexed') {
        expect(markIndexedForInternal).not.toHaveBeenCalled();
      } else {
        expect(markErrorForInternal).not.toHaveBeenCalled();
      }
    });

    test(`rejects a user JWT alone on /${endpoint}`, async () => {
      const response = await api(`/api/documents/${endpoint}`, {
        method: 'POST',
        token: userToken(),
        body: { documentId: DOC_ID, organizationId: ORG_ID },
      });

      expect(response.status).toBe(401);
      if (endpoint === 'indexed') {
        expect(markIndexedForInternal).not.toHaveBeenCalled();
      } else {
        expect(markErrorForInternal).not.toHaveBeenCalled();
      }
    });
  }
});

describe('normal document routes and user ingestion trigger', () => {
  test('normal document routes still require user authentication', async () => {
    const noToken = await api('/api/documents');
    expect(noToken.status).toBe(401);

    const internalOnly = await api('/api/documents', {
      internalToken: env.INTERNAL_SERVICE_TOKEN,
    });
    expect(internalOnly.status).toBe(401);

    const user = await api('/api/documents', { token: userToken() });
    expect(user.status).toBe(200);
    expect(listDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG_ID })
    );
  });

  test('user-authenticated process endpoint enqueues via requestIngestion', async () => {
    const response = await api(`/api/documents/${DOC_ID}/process`, {
      method: 'POST',
      token: userToken(),
      body: {},
    });

    expect(response.status).toBe(202);
    expect(requestIngestion).toHaveBeenCalledWith(
      DOC_ID,
      ORG_ID,
      'user-1',
      'member'
    );
    expect(response.body.data.jobId).toBe('job-1');
  });

  test('process endpoint requires user authentication', async () => {
    const response = await api(`/api/documents/${DOC_ID}/process`, {
      method: 'POST',
      body: {},
    });

    expect(response.status).toBe(401);
    expect(requestIngestion).not.toHaveBeenCalled();
  });
});