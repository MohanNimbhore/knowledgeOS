/**
 * Regression tests for C-01: document S3 key/bucket persistence.
 *
 * Verifies that a presigned URL is signed before insert, that the generated
 * key and configured bucket are passed to createDocument(), and that missing
 * S3 configuration fails without creating a document row.
 */

const mockS3Send = jest.fn();

jest.mock('../../src/config/env', () => ({
  env: {
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test-access-key-id',
    AWS_SECRET_ACCESS_KEY: 'test-secret-access-key',
    S3_BUCKET: 'knowledgeos-test-bucket',
    S3_PRESIGNED_UPLOAD_EXPIRY: '900',
  },
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: mockS3Send })),
  PutObjectCommand: jest.fn(),
  GetObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
  HeadObjectCommand: jest.fn(),
}));

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

jest.mock('../../src/models/document', () => ({
  createDocument: jest.fn(),
  updateStatus: jest.fn(),
  getDocumentById: jest.fn(),
  deleteDocument: jest.fn(),
  validateStatusTransition: jest.fn(),
}));

const { env } = require('../../src/config/env');
const { PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const documentModel = require('../../src/models/document');
const { registerDocumentUpload, removeDocumentWithOwnership } = require('../../src/services/documentService');

const baseData = {
  organizationId: '11111111-1111-4111-8111-111111111111',
  ownerId: '22222222-2222-4222-8222-222222222222',
  title: 'Test document',
  fileName: 'test.pdf',
  mimeType: 'application/pdf',
  fileSize: 1024,
  category: 'contracts',
  description: 'Test description',
};

const defaultEnv = {
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'test-access-key-id',
  AWS_SECRET_ACCESS_KEY: 'test-secret-access-key',
  S3_BUCKET: 'knowledgeos-test-bucket',
  S3_PRESIGNED_UPLOAD_EXPIRY: '900',
};

function createFakeDocument(args) {
  return {
    id: args.id,
    organization_id: args.organizationId,
    owner_id: args.ownerId,
    title: args.title,
    s3_key: args.s3Key,
    s3_bucket: args.s3Bucket,
    file_name: args.fileName,
    file_size: args.fileSize,
    mime_type: args.mimeType,
    status: 'uploading',
    category: args.category,
    description: args.description,
    chunk_count: 0,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(env, defaultEnv);
  getSignedUrl.mockResolvedValue('https://s3.example.com/test-presigned-url');
  documentModel.createDocument.mockImplementation(createFakeDocument);
  documentModel.updateStatus.mockResolvedValue({});
});

afterEach(() => {
  Object.assign(env, defaultEnv);
});

describe('registerDocumentUpload S3 persistence', () => {
  it('passes the generated S3 key and configured bucket to createDocument', async () => {
    const result = await registerDocumentUpload(baseData);

    expect(PutObjectCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'knowledgeos-test-bucket',
        Key: expect.stringMatching(
          new RegExp(`^uploads/${baseData.organizationId}/[^/]+/test\\.pdf$`)
        ),
        ContentType: 'application/pdf',
        ServerSideEncryption: 'AES256',
      })
    );

    const createArgs = documentModel.createDocument.mock.calls[0][0];
    const expectedKey = `uploads/${baseData.organizationId}/${createArgs.id}/test.pdf`;

    expect(createArgs).toEqual(
      expect.objectContaining({
        id: createArgs.id,
        organizationId: baseData.organizationId,
        ownerId: baseData.ownerId,
        title: baseData.title,
        s3Key: expectedKey,
        s3Bucket: 'knowledgeos-test-bucket',
        fileName: baseData.fileName,
        mimeType: baseData.mimeType,
        fileSize: baseData.fileSize,
        category: baseData.category,
        description: baseData.description,
      })
    );

    expect(result.document).toMatchObject({
      id: createArgs.id,
      s3_key: expectedKey,
      s3_bucket: 'knowledgeos-test-bucket',
    });
  });

  it('presigns before inserting so a presign failure cannot create an incomplete document', async () => {
    getSignedUrl.mockRejectedValueOnce(new Error('presign failed'));

    await expect(registerDocumentUpload(baseData)).rejects.toThrow('presign failed');

    expect(documentModel.createDocument).not.toHaveBeenCalled();
    expect(documentModel.updateStatus).not.toHaveBeenCalled();
  });

  it('fails safely with a clear error and does not insert when S3_BUCKET is missing', async () => {
    env.S3_BUCKET = '   ';

    await expect(registerDocumentUpload(baseData)).rejects.toMatchObject({
      statusCode: 500,
      code: 'S3_CONFIGURATION_MISSING',
      message: expect.stringContaining('S3_BUCKET'),
    });

    expect(documentModel.createDocument).not.toHaveBeenCalled();
    expect(getSignedUrl).not.toHaveBeenCalled();
  });

  it('fails safely with a clear error when AWS credentials are missing', async () => {
    env.AWS_SECRET_ACCESS_KEY = '';

    await expect(registerDocumentUpload(baseData)).rejects.toMatchObject({
      statusCode: 500,
      code: 'S3_CONFIGURATION_MISSING',
      message: expect.stringContaining('AWS_SECRET_ACCESS_KEY'),
    });

    expect(documentModel.createDocument).not.toHaveBeenCalled();
    expect(getSignedUrl).not.toHaveBeenCalled();
  });

  it('returns the persisted document and upload response with existing fields', async () => {
    const result = await registerDocumentUpload(baseData);

    expect(result).toEqual({
      document: expect.objectContaining({
        id: expect.any(String),
        status: 'uploading',
        s3_key: expect.any(String),
        s3_bucket: 'knowledgeos-test-bucket',
      }),
      uploadUrl: 'https://s3.example.com/test-presigned-url',
      uploadFields: {
        key: expect.any(String),
        'Content-Type': 'application/pdf',
        'x-amz-server-side-encryption': 'AES256',
      },
    });

    expect(documentModel.updateStatus).toHaveBeenCalledWith(
      result.document.id,
      baseData.organizationId,
      'uploading'
    );
  });
});

describe('removeDocumentWithOwnership', () => {
  const document = {
    id: '33333333-3333-4333-8333-333333333333',
    organization_id: '11111111-1111-4111-8111-111111111111',
    owner_id: '22222222-2222-4222-8222-222222222222',
    s3_key: 'uploads/11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333/test.pdf',
    s3_bucket: 'knowledgeos-test-bucket',
  };

  beforeEach(() => {
    documentModel.getDocumentById.mockResolvedValue(document);
    documentModel.deleteDocument.mockResolvedValue(true);
    mockS3Send.mockResolvedValue({});
  });

  it('deletes the S3 object after the database deletion succeeds', async () => {
    await expect(
      removeDocumentWithOwnership(
        document.id,
        document.organization_id,
        document.owner_id,
        'member'
      )
    ).resolves.toBe(true);

    expect(documentModel.deleteDocument).toHaveBeenCalledWith(
      document.id,
      document.organization_id,
      document.owner_id,
      'member'
    );
    expect(DeleteObjectCommand).toHaveBeenCalledWith({
      Bucket: document.s3_bucket,
      Key: document.s3_key,
    });
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    expect(
      documentModel.deleteDocument.mock.invocationCallOrder[0]
    ).toBeLessThan(DeleteObjectCommand.mock.invocationCallOrder[0]);
  });

  it('does not delete S3 when authorization or ownership fails', async () => {
    documentModel.deleteDocument.mockResolvedValue(false);

    await expect(
      removeDocumentWithOwnership(
        document.id,
        document.organization_id,
        'other-user',
        'member'
      )
    ).resolves.toBe(false);

    expect(DeleteObjectCommand).not.toHaveBeenCalled();
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('does not delete S3 when database deletion fails', async () => {
    documentModel.deleteDocument.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(
      removeDocumentWithOwnership(
        document.id,
        document.organization_id,
        document.owner_id,
        'member'
      )
    ).rejects.toThrow('database unavailable');

    expect(DeleteObjectCommand).not.toHaveBeenCalled();
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('does not delete S3 when the document is not found in the organization', async () => {
    documentModel.getDocumentById.mockResolvedValue(null);

    await expect(
      removeDocumentWithOwnership(
        document.id,
        document.organization_id,
        document.owner_id,
        'member'
      )
    ).resolves.toBe(false);

    expect(documentModel.deleteDocument).not.toHaveBeenCalled();
    expect(DeleteObjectCommand).not.toHaveBeenCalled();
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('still reports success when S3 deletion fails after the database commit', async () => {
    mockS3Send.mockRejectedValueOnce(new Error('S3 unavailable'));

    await expect(
      removeDocumentWithOwnership(
        document.id,
        document.organization_id,
        document.owner_id,
        'member'
      )
    ).resolves.toBe(true);

    expect(documentModel.deleteDocument).toHaveBeenCalledWith(
      document.id,
      document.organization_id,
      document.owner_id,
      'member'
    );
  });
});