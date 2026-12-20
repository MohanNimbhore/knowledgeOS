/**
 * Regression tests for C-03 ingestion trigger authorization.
 *
 * Verifies that user-authenticated ingestion requests enforce organization
 * scope and document ownership/admin permissions before enqueueing, and that
 * internal-service requests use the document's stored organization when the
 * body omits it.
 */

jest.mock('../../src/config/env', () => ({
  env: {
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test-access-key-id',
    AWS_SECRET_ACCESS_KEY: 'test-secret-access-key',
    S3_BUCKET: 'knowledgeos-test-bucket',
  },
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: jest.fn().mockResolvedValue({}) })),
  PutObjectCommand: jest.fn(),
  GetObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
  HeadObjectCommand: jest.fn(),
}));

jest.mock('../../src/models/document', () => ({
  getDocumentById: jest.fn(),
  getDocumentByIdAnyOrganization: jest.fn(),
  updateStatus: jest.fn(),
  validateStatusTransition: (current, next) => {
    if (current === next) return true;
    const allowed = {
      uploading: ['processing'],
      processing: ['indexed', 'error'],
      indexed: [],
      error: ['uploading', 'processing'],
    }[current];
    return Boolean(allowed && allowed.includes(next));
  },
}));

jest.mock('../../src/jobs/documentIngestionProducer', () => ({
  enqueueIngestionJob: jest.fn(),
}));

const {
  requestIngestion,
  startIngestionForInternal,
  markIndexedForInternal,
  markErrorForInternal,
} = require('../../src/services/documentService');
const {
  getDocumentById,
  getDocumentByIdAnyOrganization,
  updateStatus,
} = require('../../src/models/document');
const { enqueueIngestionJob } = require('../../src/jobs/documentIngestionProducer');

const OWNER_DOC = {
  id: 'doc-1',
  organization_id: 'org-1',
  owner_id: 'user-1',
  status: 'uploading',
  s3_key: 'uploads/org-1/doc-1/file.pdf',
  s3_bucket: 'knowledgeos-test-bucket',
  chunk_count: 0,
};

const OTHER_ORG_DOC = {
  ...OWNER_DOC,
  id: 'doc-2',
  organization_id: 'org-2',
};

beforeEach(() => {
  jest.clearAllMocks();
  getDocumentById.mockResolvedValue(OWNER_DOC);
  getDocumentByIdAnyOrganization.mockResolvedValue(OWNER_DOC);
  updateStatus.mockImplementation(async (_id, _org, status, chunkCount) => ({
    ...OWNER_DOC,
    status,
    chunk_count: chunkCount ?? OWNER_DOC.chunk_count,
  }));
  enqueueIngestionJob.mockResolvedValue({ id: 'job-123' });
});

describe('requestIngestion authorization', () => {
  it('enqueues when the authenticated user owns the document', async () => {
    const result = await requestIngestion(
      OWNER_DOC.id,
      'org-1',
      'user-1',
      'member'
    );

    expect(enqueueIngestionJob).toHaveBeenCalledWith(OWNER_DOC.id, {
      organizationId: 'org-1',
      ownerId: 'user-1',
    });
    expect(result.jobId).toBe('job-123');
  });

  it('allows organization owners/admins to enqueue another member document', async () => {
    const result = await requestIngestion(
      OWNER_DOC.id,
      'org-1',
      'user-2',
      'admin'
    );

    expect(enqueueIngestionJob).toHaveBeenCalledWith(OWNER_DOC.id, {
      organizationId: 'org-1',
      ownerId: 'user-1',
    });
    expect(result.jobId).toBe('job-123');
  });

  it('rejects a non-owner member without enqueueing', async () => {
    await expect(
      requestIngestion(OWNER_DOC.id, 'org-1', 'user-2', 'member')
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INSUFFICIENT_PERMISSIONS',
    });

    expect(enqueueIngestionJob).not.toHaveBeenCalled();
  });

  it('rejects a document from another organization without enqueueing', async () => {
    getDocumentById.mockResolvedValue(null);

    await expect(
      requestIngestion(OWNER_DOC.id, 'org-2', 'user-1', 'member')
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });

    expect(enqueueIngestionJob).not.toHaveBeenCalled();
  });

  it('marks the document errored and returns 503 when enqueue fails', async () => {
    getDocumentById
      .mockResolvedValueOnce(OWNER_DOC)
      .mockResolvedValueOnce(OWNER_DOC)
      .mockResolvedValueOnce({ ...OWNER_DOC, status: 'processing' });
    enqueueIngestionJob.mockRejectedValueOnce(new Error('Redis unavailable'));

    await expect(
      requestIngestion(OWNER_DOC.id, 'org-1', 'user-1', 'member')
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'INGESTION_QUEUE_UNAVAILABLE',
    });

    expect(updateStatus).toHaveBeenCalledWith(
      OWNER_DOC.id,
      'org-1',
      'error',
      undefined,
      'processing'
    );
  });
});

describe('internal ingestion trigger organization scope', () => {
  it('uses the provided organization for an internal trigger', async () => {
    getDocumentById.mockResolvedValue(OTHER_ORG_DOC);
    getDocumentByIdAnyOrganization.mockResolvedValue(OTHER_ORG_DOC);

    const result = await startIngestionForInternal(OTHER_ORG_DOC.id, 'org-2');

    expect(enqueueIngestionJob).toHaveBeenCalledWith(OTHER_ORG_DOC.id, {
      organizationId: 'org-2',
      ownerId: 'user-1',
    });
    expect(result.jobId).toBe('job-123');
  });

  it('uses the document stored organization when the internal body omits org', async () => {
    getDocumentByIdAnyOrganization.mockResolvedValue(OTHER_ORG_DOC);

    const result = await startIngestionForInternal(OTHER_ORG_DOC.id, undefined);

    expect(enqueueIngestionJob).toHaveBeenCalledWith(OTHER_ORG_DOC.id, {
      organizationId: 'org-2',
      ownerId: 'user-1',
    });
    expect(result.jobId).toBe('job-123');
  });

  it('rejects an internal org mismatch without enqueueing', async () => {
    getDocumentById.mockResolvedValue(null);

    await expect(
      startIngestionForInternal(OWNER_DOC.id, 'org-2')
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });

    expect(enqueueIngestionJob).not.toHaveBeenCalled();
  });
});

describe('internal status helpers', () => {
  it('marks an internal document indexed using its stored organization', async () => {
    const processingDoc = { ...OWNER_DOC, status: 'processing' };
    getDocumentByIdAnyOrganization.mockResolvedValue(processingDoc);
    getDocumentById.mockResolvedValue(processingDoc);

    await markIndexedForInternal(OWNER_DOC.id, undefined, 5);

    expect(updateStatus).toHaveBeenCalledWith(
      OWNER_DOC.id,
      'org-1',
      'indexed',
      5,
      'processing'
    );
  });

  it('marks an internal document errored using its stored organization', async () => {
    const processingDoc = { ...OWNER_DOC, status: 'processing' };
    getDocumentByIdAnyOrganization.mockResolvedValue(processingDoc);
    getDocumentById.mockResolvedValue(processingDoc);

    await markErrorForInternal(OWNER_DOC.id, undefined);

    expect(updateStatus).toHaveBeenCalledWith(
      OWNER_DOC.id,
      'org-1',
      'error',
      undefined,
      'processing'
    );
  });
});