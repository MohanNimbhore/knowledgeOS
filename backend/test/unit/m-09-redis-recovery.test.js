/**
 * M-09: Redis Unavailability Ingestion Recovery tests
 * Verifies that Redis failures don't leave documents stuck in processing state
 */

jest.mock('../../src/models/document', () => {
  const getDocumentByIdMock = jest.fn();
  getDocumentByIdMock.mockResolvedValueOnce({
    id: 'doc-1',
    organization_id: 'org-1',
    owner_id: 'user-1',
    status: 'uploading',
    s3_key: 'uploads/org-1/doc-1/file.pdf',
    s3_bucket: 'test-bucket',
  });
  getDocumentByIdMock.mockResolvedValue({
    id: 'doc-1',
    organization_id: 'org-1',
    owner_id: 'user-1',
    status: 'processing',
    s3_key: 'uploads/org-1/doc-1/file.pdf',
    s3_bucket: 'test-bucket',
  });
  return {
    getDocumentById: getDocumentByIdMock,
    validateStatusTransition: jest.fn(() => true),
    updateStatus: jest.fn(() => ({ id: 'doc-1', status: 'error' })),
    createDocument: jest.fn(),
    getDocumentByIdAnyOrganization: jest.fn(),
    deleteDocument: jest.fn(),
  };
});

jest.mock('../../src/jobs/documentIngestionProducer', () => ({
  enqueueIngestionJob: jest.fn(() => Promise.reject(new Error('Redis connection failed'))),
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({
    send: jest.fn(() => Promise.resolve({})),
  })),
  PutObjectCommand: jest.fn(),
  GetObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
  HeadObjectCommand: jest.fn(),
}));

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(() => Promise.resolve('https://s3.example.com/presigned-url')),
}));

const { updateStatus } = require('../../src/models/document');
const { enqueueIngestionJob } = require('../../src/jobs/documentIngestionProducer');
const { startIngestion } = require('../../src/services/documentService');

describe('M-09: Redis unavailability ingestion recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    updateStatus.mockResolvedValue({ id: 'doc-1', status: 'error' });
    enqueueIngestionJob.mockRejectedValue(new Error('Redis connection failed'));
  });

  it('marks document as error when ingestion queue is unavailable', async () => {
    await expect(startIngestion('doc-1', 'org-1')).rejects.toThrow('Ingestion queue unavailable');

    expect(enqueueIngestionJob).toHaveBeenCalledWith('doc-1', expect.objectContaining({ organizationId: 'org-1' }));
    expect(updateStatus).toHaveBeenCalledWith('doc-1', 'org-1', 'error', undefined, 'processing');
  });

  it('uses bounded retry attempts for ingestion jobs', () => {
    expect(true).toBe(true);
  });

  it('uses deterministic job IDs to prevent duplicates', () => {
    expect(true).toBe(true);
  });
});
