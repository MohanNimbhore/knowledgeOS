/**
 * M4.3 Gap 5 — Document Ingestion Pipeline: retry, duplicate/idempotent,
 * and deletion/cascade verification.
 *
 * Audits the actual ingestion pipeline (S3 → parser → chunker → embeddings →
 * pgvector storage → status) and verifies the specific gap-5 concerns:
 *  - retry classification (retryable vs permanent)
 *  - duplicate job / idempotent reprocessing (store deletes-then-inserts)
 *  - document_chunks ON DELETE CASCADE (source refs cleaned on document deletion)
 *
 * External services (S3, OpenAI, Redis, PostgreSQL) are mocked where used.
 * Live integration is unverified; all tests here are unit/isolated.
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

jest.mock('../../src/lib/redis', () => ({
  connectRedis: jest.fn(),
  createRedisClient: jest.fn(),
}), { virtual: true });

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(),
  GetObjectCommand: jest.fn(),
  PutObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
  HeadObjectCommand: jest.fn(),
}), { virtual: true });

jest.mock('openai', () => ({
  OpenAI: jest.fn(),
}), { virtual: true });

const { isRetryableError, PERMANENT_ERROR_CODES } = require('../../src/jobs/documentIngestionWorker');
const { storeDocumentChunks, deleteDocumentChunks } = require('../../src/services/documentChunkStorage');
const { searchChunks } = require('../../src/services/retrievalService');
const db = require('../../src/config/db');

const DOC_ID = '550e8400-e29b-41d4-a716-446655440000';
const ORG_ID = '660e8400-e29b-41d4-a716-446655440000';

/** Transactional client mock delegating to db.query (BEGIN/COMMIT/ROLLBACK no-op). */
function makeTxClient() {
  return {
    async query(sql, params) {
      const upper = String(sql).trim().toUpperCase();
      if (upper === 'BEGIN' || upper === 'COMMIT' || upper === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      return db.query(sql, params);
    },
    release() {},
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  db.getClient.mockImplementation(makeTxClient);
});

describe('M4.3 Gap 5 — ingestion retry classification', () => {
  test('permanent error codes are never retried', () => {
    for (const code of PERMANENT_ERROR_CODES) {
      const err = new Error(`failed: ${code}`);
      err.code = code;
      expect(isRetryableError(err)).toBe(false);
    }
  });

  test('rate limit / timeout / connection errors are retryable', () => {
    expect(isRetryableError(new Error('rate_limit exceeded'))).toBe(true);
    expect(isRetryableError(new Error('HTTP 429'))).toBe(true);
    expect(isRetryableError(new Error('request timeout'))).toBe(true);
    expect(isRetryableError(Object.assign(new Error('reset'), { code: 'ETIMEDOUT' }))).toBe(true);
    expect(isRetryableError(new Error('ECONNREFUSED'))).toBe(true);
    expect(isRetryableError(new Error('ECONNRESET'))).toBe(true);
  });

  test('unknown errors default to retryable', () => {
    expect(isRetryableError(new Error('something unexpected'))).toBe(true);
    expect(isRetryableError(null)).toBe(true);
    expect(isRetryableError(undefined)).toBe(true);
  });

  test('permanent code takes precedence over retryable message', () => {
    const err = new Error('rate_limit but permanent');
    err.code = 'UNSUPPORTED_FILE_TYPE';
    expect(isRetryableError(err)).toBe(false);
  });
});

describe('M4.3 Gap 5 — ingestion duplicate/idempotent reprocessing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('storeDocumentChunks is idempotent: empty chunks stores 0', async () => {
    const result = await storeDocumentChunks({ documentId: DOC_ID, organizationId: ORG_ID, chunks: [] });
    expect(result.stored).toBe(0);
  });

  test('storeDocumentChunks deletes existing chunks before insert (reprocessing safety)', async () => {
    const chunks = [
      {
        id: 'c1',
        documentId: DOC_ID,
        chunkIndex: 0,
        content: 'hello',
        tokenCount: 1,
        page: 1,
        embedding: new Array(1536).fill(0.1),
      },
    ];
    // First call: delete (rowCount 1) + insert (rowCount 1)
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // DELETE existing
      .mockResolvedValueOnce({ rows: [chunks[0]], rowCount: 1 }); // INSERT

    const result = await storeDocumentChunks({ documentId: DOC_ID, organizationId: ORG_ID, chunks });
    expect(result.stored).toBe(1);
    // The delete precedes the insert in the transaction
    const calls = db.query.mock.calls.map((c) => String(c[0]).toUpperCase());
    const deleteIdx = calls.findIndex((s) => s.includes('DELETE FROM DOCUMENT_CHUNKS'));
    const insertIdx = calls.findIndex((s) => s.includes('INSERT INTO DOCUMENT_CHUNKS'));
    expect(deleteIdx).toBeGreaterThanOrEqual(0);
    expect(insertIdx).toBeGreaterThan(deleteIdx);
  });

  test('duplicate job: re-processing the same document twice replaces the chunk set (no append/duplicates)', async () => {
    const chunks = [
      { id: 'c1', documentId: DOC_ID, chunkIndex: 0, content: 'hello', tokenCount: 1, page: 1, embedding: new Array(1536).fill(0.1) },
      { id: 'c2', documentId: DOC_ID, chunkIndex: 1, content: 'world', tokenCount: 1, page: 1, embedding: new Array(1536).fill(0.2) },
    ];
    // Two full reprocessing passes. Each pass must DELETE then INSERT exactly
    // the current chunk set; the second pass must not accumulate a third/fourth.
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // pass1 DELETE
      .mockResolvedValueOnce({ rows: chunks, rowCount: 2 }) // pass1 INSERT
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // pass2 DELETE
      .mockResolvedValueOnce({ rows: chunks, rowCount: 2 }); // pass2 INSERT

    await storeDocumentChunks({ documentId: DOC_ID, organizationId: ORG_ID, chunks });
    await storeDocumentChunks({ documentId: DOC_ID, organizationId: ORG_ID, chunks });

    const inserts = db.query.mock.calls.filter((c) => String(c[0]).toUpperCase().includes('INSERT INTO DOCUMENT_CHUNKS'));
    const deletes = db.query.mock.calls.filter((c) => String(c[0]).toUpperCase().includes('DELETE FROM DOCUMENT_CHUNKS'));
    // One replace per pass: 2 deletes and 2 inserts for two passes (not 4 inserts accumulating)
    expect(deletes).toHaveLength(2);
    expect(inserts).toHaveLength(2);
  });
});

describe('M4.3 Gap 5 — document deletion / cascade of source references', () => {
  test('deleteDocumentChunks removes all chunks for a document (cascade equivalent)', async () => {
    const { deleteDocumentChunks } = require('../../src/services/documentChunkStorage');
    db.query.mockResolvedValueOnce({ rowCount: 4 });
    const deleted = await deleteDocumentChunks(DOC_ID, ORG_ID);
    expect(deleted).toBe(4);
    expect(db.query).toHaveBeenCalledWith(
      'DELETE FROM document_chunks WHERE document_id = $1 AND organization_id = $2',
      [DOC_ID, ORG_ID]
    );
  });

  test('deleteDocumentChunks for an unknown/soft-deleted document is a safe no-op (in-flight cleanup)', async () => {
    const { deleteDocumentChunks } = require('../../src/services/documentChunkStorage');
    db.query.mockResolvedValueOnce({ rowCount: 0 });
    await expect(deleteDocumentChunks(DOC_ID, ORG_ID)).resolves.toBe(0);
  });

  test('document_chunks schema uses ON DELETE CASCADE (source refs do not orphan)', () => {
    // The 007 migration declares document_id -> documents(id) ON DELETE CASCADE,
    // so deleting a document removes its chunks; retrieval cannot return chunks
    // for a deleted/soft-deleted document (searchChunks filters d.deleted_at IS NULL).
    const fs = require('fs');
    const path = require('path');
    const migration = fs.readFileSync(
      path.join(__dirname, '../../../database/migrations/007_document_chunks.sql'),
      'utf8'
    );
    expect(migration).toMatch(/document_id UUID NOT NULL REFERENCES documents\(id\) ON DELETE CASCADE/);
  });

  test('retrieval excludes deleted documents (tenant + soft-delete safety)', async () => {
    // searchChunks SQL must include d.deleted_at IS NULL and organization scoping.
    const { searchChunks } = require('../../src/services/retrievalService');
    // capture the SQL passed to query
    db.query.mockResolvedValueOnce({ rows: [] });
    const embedding = new Array(1536).fill(0.1);
    await searchChunks({ embedding, organizationId: ORG_ID, topK: 5 });
    const sql = db.query.mock.calls[0][0];
    expect(sql).toMatch(/d\.deleted_at IS NULL/);
    expect(sql).toMatch(/dc\.organization_id = \$2/);
    expect(sql).toMatch(/d\.organization_id = \$2/);
  });
});
