/**
 * Document business logic service.
 * Handles S3 presigned URLs, file validation, and processing status transitions.
 */

const { randomUUID } = require('crypto');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const {
  createDocument,
  getDocumentById,
  getDocumentByIdAnyOrganization,
  updateStatus,
  deleteDocument,
  validateStatusTransition,
} = require('../models/document');
const { enqueueIngestionJob } = require('../jobs/documentIngestionProducer');
const { env } = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

// Allowed file types and max size (25 MB)
const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/html',
];

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB

const s3Client = new S3Client({
  region: env.AWS_REGION,
  credentials: {
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
  },
});

/**
 * Ensure required S3 configuration is present before signing a request.
 * @throws {AppError} If required S3 settings are missing
 */
function assertS3Configuration() {
  const missing = [];
  if (!env.AWS_REGION) missing.push('AWS_REGION');
  if (!env.AWS_ACCESS_KEY_ID) missing.push('AWS_ACCESS_KEY_ID');
  if (!env.AWS_SECRET_ACCESS_KEY) missing.push('AWS_SECRET_ACCESS_KEY');
  if (!env.S3_BUCKET || !env.S3_BUCKET.trim()) missing.push('S3_BUCKET');

  if (missing.length > 0) {
    throw new AppError(
      `S3 configuration is missing: ${missing.join(', ')}`,
      500,
      'S3_CONFIGURATION_MISSING'
    );
  }
}

/**
 * Validate file upload parameters.
 * @param {Object} fileInfo - File info
 * @param {string} fileInfo.fileName - Original file name
 * @param {string} fileInfo.mimeType - MIME type
 * @param {number} fileInfo.fileSize - File size in bytes
 * @throws {AppError} If validation fails
 */
function validateFileUpload({ fileName, mimeType, fileSize }) {
  if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
    throw new AppError(
      `Unsupported file type: ${mimeType}. Allowed: PDF, TXT, MD, DOCX, HTML`,
      400,
      'UNSUPPORTED_FILE_TYPE'
    );
  }

  if (fileSize > MAX_FILE_SIZE) {
    throw new AppError(
      'File size exceeds 25 MB limit',
      400,
      'FILE_TOO_LARGE'
    );
  }

  if (fileSize === 0) {
    throw new AppError('File cannot be empty', 400, 'EMPTY_FILE');
  }
}

/**
 * Generate a presigned POST URL for direct S3 upload.
 * @param {Object} params - Upload parameters
 * @param {string} params.organizationId - Organization UUID
 * @param {string} params.documentId - Document UUID
 * @param {string} params.fileName - Original file name
 * @param {string} params.mimeType - MIME type
 * @param {number} params.fileSize - File size in bytes
 * @returns {Promise<Object>} { uploadUrl, uploadFields, s3Key, s3Bucket }
 */
async function getPresignedUploadUrl({ organizationId, documentId, fileName, mimeType, fileSize }) {
  validateFileUpload({ fileName, mimeType, fileSize });
  assertS3Configuration();

  const s3Key = `uploads/${organizationId}/${documentId}/${fileName}`;

  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: s3Key,
    ContentType: mimeType,
    // Server-side encryption
    ServerSideEncryption: 'AES256',
  });

  const uploadUrl = await getSignedUrl(s3Client, command, {
    expiresIn: parseInt(env.S3_PRESIGNED_UPLOAD_EXPIRY, 10),
  });

  return {
    uploadUrl,
    uploadFields: {
      key: s3Key,
      'Content-Type': mimeType,
      'x-amz-server-side-encryption': 'AES256',
    },
    s3Key,
    s3Bucket: env.S3_BUCKET,
  };
}

/**
 * Generate a presigned GET URL for direct S3 download.
 * @param {Object} params - Download parameters
 * @param {string} params.s3Key - S3 object key
 * @param {string} [params.responseContentDisposition] - Content-Disposition header
 * @returns {Promise<string>} Presigned download URL
 */
async function getPresignedDownloadUrl({ s3Key, responseContentDisposition }) {
  const command = new GetObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: s3Key,
    ...(responseContentDisposition ? { ResponseContentDisposition: responseContentDisposition } : {}),
  });

  return getSignedUrl(s3Client, command, {
    expiresIn: parseInt(env.S3_PRESIGNED_GET_EXPIRY, 10),
  });
}

/**
 * Register a document upload (create metadata record + get presigned URL).
 * @param {Object} data - Document upload data
 * @param {string} data.organizationId - Organization UUID
 * @param {string} data.ownerId - Owner user UUID
 * @param {string} data.title - Document title
 * @param {string} data.fileName - Original file name
 * @param {string} data.mimeType - MIME type
 * @param {number} data.fileSize - File size in bytes
 * @param {string} [data.category] - Document category
 * @param {string} [data.description] - Document description
 * @returns {Promise<Object>} { document, uploadUrl, uploadFields }
 */
async function registerDocumentUpload(data) {
  const documentId = randomUUID();

  const { uploadUrl, uploadFields, s3Key, s3Bucket } = await getPresignedUploadUrl({
    organizationId: data.organizationId,
    documentId,
    fileName: data.fileName,
    mimeType: data.mimeType,
    fileSize: data.fileSize,
  });

  const document = await createDocument({
    id: documentId,
    organizationId: data.organizationId,
    ownerId: data.ownerId,
    title: data.title,
    s3Key,
    s3Bucket,
    fileName: data.fileName,
    mimeType: data.mimeType,
    fileSize: data.fileSize,
    category: data.category,
    description: data.description,
  });

  await updateStatus(document.id, data.organizationId, 'uploading');

  return {
    document,
    uploadUrl,
    uploadFields,
  };
}

/**
 * Verify that an S3 object exists using HEAD request.
 * @param {string} s3Key - S3 object key
 * @param {string} s3Bucket - S3 bucket name
 * @returns {Promise<boolean>} True if object exists
 */
async function verifyS3ObjectExists(s3Key, s3Bucket) {
  try {
    const headCommand = new HeadObjectCommand({
      Bucket: s3Bucket,
      Key: s3Key,
    });
    await s3Client.send(headCommand);
    return true;
  } catch (err) {
    if (err.name === 'NotFound' || err.$metadata.httpStatusCode === 404) {
      return false;
    }
    throw err;
  }
}

/**
 * Mark a document as processing after S3 upload confirmation.
 * Verifies the S3 object exists before transitioning status.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<Object|null>} Updated document
 */
async function markProcessing(documentId, organizationId) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  const currentStatus = document.status;

  if (!validateStatusTransition(currentStatus, 'processing')) {
    throw new AppError(
      `Invalid status transition from '${currentStatus}' to 'processing'`,
      400,
      'INVALID_STATUS_TRANSITION'
    );
  }

  const exists = await verifyS3ObjectExists(document.s3_key, document.s3_bucket);
  if (!exists) {
    throw new AppError('S3 object not found. Upload may not have completed.', 400, 'S3_OBJECT_NOT_FOUND');
  }

  return updateStatus(documentId, organizationId, 'processing', undefined, currentStatus);
}

/**
 * Mark a document as indexed after successful ingestion.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @param {number} chunkCount - Number of chunks created
 * @returns {Promise<Object|null>} Updated document
 */
async function markIndexed(documentId, organizationId, chunkCount) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  const currentStatus = document.status;

  if (!validateStatusTransition(currentStatus, 'indexed')) {
    throw new AppError(
      `Invalid status transition from '${currentStatus}' to 'indexed'`,
      400,
      'INVALID_STATUS_TRANSITION'
    );
  }

  return updateStatus(documentId, organizationId, 'indexed', chunkCount, currentStatus);
}

/**
 * Mark a document as errored.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<Object|null>} Updated document
 */
async function markError(documentId, organizationId) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  const currentStatus = document.status;

  if (!validateStatusTransition(currentStatus, 'error')) {
    throw new AppError(
      `Invalid status transition from '${currentStatus}' to 'error'`,
      400,
      'INVALID_STATUS_TRANSITION'
    );
  }

  return updateStatus(documentId, organizationId, 'error', undefined, currentStatus);
}

/**
 * Resolve a document for an internal request, optionally scoped to an org.
 * When org is omitted, the document's stored organization is used for the
 * subsequent scoped operation. Internal callers are trusted via the shared
 * service token; user requests always pass their org and ownership check.
 * @param {string} documentId - Document UUID
 * @param {string} [organizationId] - Optional organization UUID
 * @returns {Promise<Object|null>} Document record or null
 */
async function getInternalDocument(documentId, organizationId) {
  if (organizationId) {
    return getDocumentById(documentId, organizationId);
  }
  return getDocumentByIdAnyOrganization(documentId);
}

/**
 * Mark a document processing and enqueue its ingestion job.
 * Reverts to error if the job cannot be enqueued.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<Object>} Processing document and job ID
 */
async function startIngestion(documentId, organizationId) {
  const document = await markProcessing(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  try {
    const job = await enqueueIngestionJob(documentId, {
      organizationId,
      ownerId: document.owner_id,
    });
    return { document, jobId: job.id };
  } catch (_err) {
    await markError(documentId, organizationId);
    throw new AppError(
      'Ingestion queue unavailable',
      503,
      'INGESTION_QUEUE_UNAVAILABLE'
    );
  }
}

/**
 * Start ingestion for an authenticated user after ownership/org checks.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - User's organization UUID
 * @param {string} userId - Authenticated user UUID
 * @param {string} userRole - Verified organization role
 * @returns {Promise<Object>} Processing document and job ID
 */
async function requestIngestion(documentId, organizationId, userId, userRole) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  if (
    document.owner_id !== userId &&
    userRole !== 'owner' &&
    userRole !== 'admin'
  ) {
    throw new AppError(
      'Insufficient permissions',
      403,
      'INSUFFICIENT_PERMISSIONS'
    );
  }

  return startIngestion(documentId, organizationId);
}

/**
 * Start ingestion for an internal service request.
 * @param {string} documentId - Document UUID
 * @param {string} [organizationId] - Optional org scope
 * @returns {Promise<Object>} Processing document and job ID
 */
async function startIngestionForInternal(documentId, organizationId) {
  const document = await getInternalDocument(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }
  return startIngestion(documentId, document.organization_id);
}

/**
 * Mark an internal document indexed using its stored org scope.
 * @param {string} documentId - Document UUID
 * @param {string} [organizationId] - Optional org scope
 * @param {number} chunkCount - Chunk count
 * @returns {Promise<Object>} Updated document
 */
async function markIndexedForInternal(documentId, organizationId, chunkCount) {
  const document = await getInternalDocument(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }
  return markIndexed(documentId, document.organization_id, chunkCount);
}

/**
 * Mark an internal document errored using its stored org scope.
 * @param {string} documentId - Document UUID
 * @param {string} [organizationId] - Optional org scope
 * @returns {Promise<Object>} Updated document
 */
async function markErrorForInternal(documentId, organizationId) {
  const document = await getInternalDocument(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }
  return markError(documentId, document.organization_id);
}

/**
 * Reprocess a failed document (re-enqueue ingestion).
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<Object>} { document, uploadUrl, uploadFields }
 */
async function reprocessDocument(documentId, organizationId) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  const currentStatus = document.status;

  // Allow reprocessing from 'error' status back to 'uploading'
  if (!validateStatusTransition(currentStatus, 'uploading')) {
    throw new AppError(
      `Invalid status transition from '${currentStatus}' to 'uploading'`,
      400,
      'INVALID_STATUS_TRANSITION'
    );
  }

  // Reset status to uploading and generate new presigned URL
  await updateStatus(documentId, organizationId, 'uploading', undefined, currentStatus);

  const { uploadUrl, uploadFields, s3Key } = await getPresignedUploadUrl({
    organizationId,
    documentId,
    fileName: document.file_name,
    mimeType: document.mime_type,
    fileSize: document.file_size,
  });

  return {
    document: { ...document, s3_key: s3Key },
    uploadUrl,
    uploadFields,
  };
}

/**
 * Get a presigned download URL for a document.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<{ downloadUrl: string, fileName: string, mimeType: string }>}
 */
async function getDocumentDownloadUrl(documentId, organizationId) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  if (document.status === 'error') {
    throw new AppError('Document is in error state', 400, 'DOCUMENT_ERROR');
  }

  const downloadUrl = await getPresignedDownloadUrl({
    s3Key: document.s3_key,
    responseContentDisposition: `attachment; filename="${document.file_name}"`,
  });

  return {
    downloadUrl,
    fileName: document.file_name,
    mimeType: document.mime_type,
  };
}

/**
 * Delete a document (soft delete) and remove its S3 object.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<void>}
 */
async function removeDocument(documentId, organizationId) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }

  // Remove the S3 object
  try {
    const deleteCommand = new DeleteObjectCommand({
      Bucket: document.s3_bucket,
      Key: document.s3_key,
    });
    await s3Client.send(deleteCommand);
  } catch (s3Err) {
    // Log but continue - DB soft-delete should still happen
    console.error('S3 delete failed (continuing with DB soft-delete):', s3Err.message);
  }

  const deleted = await deleteDocument(documentId, organizationId);
  if (!deleted) {
    throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }
}

/**
 * Delete a document with ownership enforcement and remove its S3 object.
 * The database soft delete and chunk deletion are atomic in deleteDocument;
 * the S3 object is removed after the database commit so an unauthorized or
 * concurrent deletion cannot remove storage. S3 removal remains best-effort
 * and logged, matching the existing deletion behavior.
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @param {string} userId - User UUID
 * @param {string} userRole - User role (owner, admin, member)
 * @returns {Promise<boolean>} True if deleted
 */
async function removeDocumentWithOwnership(documentId, organizationId, userId, userRole) {
  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    return false;
  }

  const deleted = await deleteDocument(
    documentId,
    organizationId,
    userId,
    userRole
  );
  if (!deleted) {
    return false;
  }

  try {
    const deleteCommand = new DeleteObjectCommand({
      Bucket: document.s3_bucket,
      Key: document.s3_key,
    });
    await s3Client.send(deleteCommand);
  } catch (s3Err) {
    console.error('S3 delete failed (continuing after DB soft-delete):', s3Err.message);
  }

  return true;
}

module.exports = {
  validateFileUpload,
  getPresignedUploadUrl,
  getPresignedDownloadUrl,
  registerDocumentUpload,
  markProcessing,
  markIndexed,
  markError,
  requestIngestion,
  startIngestionForInternal,
  markIndexedForInternal,
  markErrorForInternal,
  reprocessDocument,
  getDocumentDownloadUrl,
  removeDocument,
  removeDocumentWithOwnership,
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE,
};
