/**
 * Regression tests for C-01: createDocument SQL persistence.
 *
 * Verifies that the INSERT includes and binds s3_key/s3_bucket, including
 * when the service supplies a client-generated document id.
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

const db = require('../../src/config/db');
const { createDocument, deleteDocument } = require('../../src/models/document');

const baseData = {
  id: '33333333-3333-4333-8333-333333333333',
  organizationId: '11111111-1111-4111-8111-111111111111',
  ownerId: '22222222-2222-4222-8222-222222222222',
  title: 'Test document',
  s3Key: 'uploads/11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333/test.pdf',
  s3Bucket: 'knowledgeos-test-bucket',
  fileName: 'test.pdf',
  fileSize: 2048,
  mimeType: 'application/pdf',
  category: 'contracts',
  description: 'Test description',
};

const expectedRow = {
  id: baseData.id,
  organization_id: baseData.organizationId,
  owner_id: baseData.ownerId,
  title: baseData.title,
  s3_key: baseData.s3Key,
  s3_bucket: baseData.s3Bucket,
  file_name: baseData.fileName,
  file_size: baseData.fileSize,
  mime_type: baseData.mimeType,
  status: 'uploading',
  category: baseData.category,
  description: baseData.description,
  chunk_count: 0,
  created_at: new Date(),
  updated_at: new Date(),
};

beforeEach(() => {
  jest.clearAllMocks();
  db.query.mockResolvedValue({ rows: [expectedRow], rowCount: 1 });
});

describe('createDocument SQL persistence', () => {
  it('inserts s3_key and s3_bucket with the generated document id', async () => {
    const result = await createDocument(baseData);

    const [sql, params] = db.query.mock.calls[0];

    expect(sql).toContain('INSERT INTO documents');
    expect(sql).toContain('id, organization_id, owner_id, title, s3_key, s3_bucket');
    expect(sql).toContain("$1, $2, $3, $4, $5, $6");
    expect(params).toEqual([
      baseData.id,
      baseData.organizationId,
      baseData.ownerId,
      baseData.title,
      baseData.s3Key,
      baseData.s3Bucket,
      baseData.fileName,
      baseData.fileSize,
      baseData.mimeType,
      baseData.category,
      baseData.description,
    ]);
    expect(result).toEqual(expectedRow);
  });

  it('still inserts without an explicit id when omitted', async () => {
    const { id, ...withoutId } = baseData;

    await createDocument(withoutId);

    const [sql, params] = db.query.mock.calls[0];

    expect(sql).toContain('INSERT INTO documents (organization_id');
    expect(sql).not.toMatch(/INSERT INTO documents \(id, organization_id/);
    expect(params).toEqual([
      baseData.organizationId,
      baseData.ownerId,
      baseData.title,
      baseData.s3Key,
      baseData.s3Bucket,
      baseData.fileName,
      baseData.fileSize,
      baseData.mimeType,
      baseData.category,
      baseData.description,
    ]);
    expect(params).toHaveLength(10);
  });
});

describe('deleteDocument authorization and chunk cleanup', () => {
  const DOC_ID = '33333333-3333-4333-8333-333333333333';
  const ORG_ID = '11111111-1111-4111-8111-111111111111';
  const USER_ID = '22222222-2222-4222-8222-222222222222';

  function createClient({ updateRowCount = 1, chunkRowCount = 0, chunkError } = {}) {
    return {
      query: jest.fn(async (sql) => {
        if (sql === 'BEGIN') return {};
        if (sql.includes('UPDATE documents')) {
          return {
            rows: updateRowCount > 0 ? [{ id: DOC_ID }] : [],
            rowCount: updateRowCount,
          };
        }
        if (sql.includes('DELETE FROM document_chunks')) {
          if (chunkError) throw chunkError;
          return { rowCount: chunkRowCount };
        }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') return {};
        return {};
      }),
      release: jest.fn(),
    };
  }

  it('soft-deletes the document and deletes its chunks in one transaction', async () => {
    const client = createClient({ updateRowCount: 1, chunkRowCount: 2 });
    db.getClient.mockResolvedValue(client);

    const result = await deleteDocument(DOC_ID, ORG_ID, USER_ID, 'member');

    expect(result).toBe(true);
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN',
      expect.stringContaining('UPDATE documents'),
      expect.stringContaining('DELETE FROM document_chunks'),
      'COMMIT',
    ]);
    expect(client.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE documents'),
      [DOC_ID, ORG_ID, USER_ID]
    );
    expect(client.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('DELETE FROM document_chunks'),
      [DOC_ID, ORG_ID]
    );
    expect(client.release).toHaveBeenCalled();
  });

  it('allows owners and admins to delete any document in the organization', async () => {
    const client = createClient({ updateRowCount: 1, chunkRowCount: 1 });
    db.getClient.mockResolvedValue(client);

    await expect(
      deleteDocument(DOC_ID, ORG_ID, USER_ID, 'admin')
    ).resolves.toBe(true);

    expect(client.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE documents'),
      [DOC_ID, ORG_ID]
    );
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN',
      expect.stringContaining('UPDATE documents'),
      expect.stringContaining('DELETE FROM document_chunks'),
      'COMMIT',
    ]);
  });

  it('rejects a member deleting another user document before deleting chunks', async () => {
    const client = createClient({ updateRowCount: 0 });
    db.getClient.mockResolvedValue(client);

    await expect(
      deleteDocument(DOC_ID, ORG_ID, USER_ID, 'member')
    ).resolves.toBe(false);

    const queries = client.query.mock.calls;
    expect(queries).toHaveLength(3);
    expect(queries[2][0]).toBe('ROLLBACK');
    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM document_chunks'),
      expect.anything()
    );
    expect(client.release).toHaveBeenCalled();
  });

  it('rejects a document from another organization', async () => {
    const client = createClient({ updateRowCount: 0 });
    db.getClient.mockResolvedValue(client);

    await expect(
      deleteDocument(DOC_ID, '44444444-4444-4444-8444-444444444444', USER_ID, 'admin')
    ).resolves.toBe(false);

    expect(client.query).toHaveBeenCalledTimes(3);
    expect(client.query.mock.calls[2][0]).toBe('ROLLBACK');
    expect(client.release).toHaveBeenCalled();
  });

  it('rolls back the soft delete when chunk deletion fails', async () => {
    const client = createClient({
      updateRowCount: 1,
      chunkError: new Error('chunk delete failed'),
    });
    db.getClient.mockResolvedValue(client);

    await expect(
      deleteDocument(DOC_ID, ORG_ID, USER_ID, 'member')
    ).rejects.toThrow('chunk delete failed');

    const queries = client.query.mock.calls.map(([sql]) => sql);
    expect(queries).toContain('ROLLBACK');
    expect(queries).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });
});