/**
 * Document controllers.
 */

const {
  registerDocumentUpload,
  getDocumentDownloadUrl,
  removeDocumentWithOwnership,
  markProcessing,
  markIndexed,
  markError,
} = require('../services/documentService');
const {
  getDocumentById,
  updateDocument,
} = require('../models/document');
const { enqueueIngestionJob } = require('../jobs/documentIngestionProducer');

/**
 * POST /api/documents
 * Register a document upload and get presigned S3 URL.
 */
async function uploadController(req, res, next) {
  try {
    const {
      title,
      fileName,
      mimeType,
      fileSize,
      category,
      description,
    } = req.body;

    const result = await registerDocumentUpload({
      organizationId: req.user.organizationId,
      ownerId: req.user.id,
      title,
      fileName,
      mimeType,
      fileSize: parseInt(fileSize, 10),
      category,
      description,
    });

    res.status(201).json({
      data: {
        document: {
          id: result.document.id,
          title: result.document.title,
          fileName: result.document.file_name,
          mimeType: result.document.mime_type,
          status: result.document.status,
          category: result.document.category,
          chunkCount: result.document.chunk_count,
          createdAt: result.document.created_at,
        },
        uploadUrl: result.uploadUrl,
        uploadFields: result.uploadFields,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/documents
 * List documents for the user's organization.
 */
async function listController(req, res, next) {
  try {
    const { DocumentModel } = require('../models/document');
    const { status, category, limit, cursor } = req.query;

    const result = await DocumentModel.listDocuments({
      organizationId: req.user.organizationId,
      status,
      category,
      limit: limit ? parseInt(limit, 10) : 20,
      cursor,
    });

    res.status(200).json({
      data: result.documents.map((doc) => ({
        id: doc.id,
        title: doc.title,
        description: doc.description,
        fileName: doc.file_name,
        fileSize: doc.file_size,
        mimeType: doc.mime_type,
        status: doc.status,
        category: doc.category,
        chunkCount: doc.chunk_count,
        createdAt: doc.created_at,
        updatedAt: doc.updated_at,
      })),
      meta: {
        requestId: req.requestId,
        pagination: {
          cursor: result.nextCursor,
          hasMore: result.hasMore,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/documents/:id
 * Get document metadata.
 */
async function getController(req, res, next) {
  try {
    const document = await getDocumentById(
      req.params.id,
      req.user.organizationId
    );

    if (!document) {
      return res.status(404).json({
        error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' },
      });
    }

    res.status(200).json({
      data: {
        id: document.id,
        title: document.title,
        description: document.description,
        fileName: document.file_name,
        fileSize: document.file_size,
        mimeType: document.mime_type,
        status: document.status,
        category: document.category,
        chunkCount: document.chunk_count,
        metadata: document.metadata,
        createdAt: document.created_at,
        updatedAt: document.updated_at,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/documents/:id
 * Update document metadata (title, description, category).
 */
async function updateController(req, res, next) {
  try {
    const { title, description, category } = req.body;

    const document = await updateDocument(
      req.params.id,
      req.user.organizationId,
      { title, description, category },
      req.user.id,
      req.user.role
    );

    if (!document) {
      return res.status(404).json({
        error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document not found or insufficient permissions' },
      });
    }

    res.status(200).json({
      data: {
        id: document.id,
        title: document.title,
        description: document.description,
        category: document.category,
        updatedAt: document.updated_at,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/documents/:id
 * Soft-delete a document.
 */
async function deleteController(req, res, next) {
  try {
    const removed = await removeDocumentWithOwnership(
      req.params.id,
      req.user.organizationId,
      req.user.id,
      req.user.role
    );

    if (!removed) {
      return res.status(404).json({
        error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document not found or insufficient permissions' },
      });
    }

    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/documents/:id/download-url
 * Get presigned download URL.
 */
async function downloadUrlController(req, res, next) {
  try {
    const { downloadUrl, fileName, mimeType } = await getDocumentDownloadUrl(
      req.params.id,
      req.user.organizationId
    );

    res.status(200).json({
      data: {
        downloadUrl,
        fileName,
        mimeType,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/documents/:id/reprocess
 * Re-enqueue ingestion for a failed document.
 */
async function reprocessController(req, res, next) {
  try {
    const { reprocessDocument } = require('../services/documentService');
    const result = await reprocessDocument(
      req.params.id,
      req.user.organizationId
    );

    res.status(200).json({
      data: {
        document: {
          id: result.document.id,
          status: result.document.status,
        },
        uploadUrl: result.uploadUrl,
        uploadFields: result.uploadFields,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Internal: mark document processing and enqueue ingestion job (called by S3 event handler).
 * If the ingestion job cannot be enqueued (Redis unavailable), the document is marked
 * as errored and a 503 is returned. The document is never falsely reported as queued.
 */
async function setProcessingController(req, res, next) {
  try {
    const { documentId } = req.body;

    // Mark document as processing with status validation
    const document = await markProcessing(documentId, req.user.organizationId);

    if (!document) {
      return res.status(404).json({
        error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' },
      });
    }

    // Enqueue ingestion job. If this fails, revert to error state.
    try {
      await enqueueIngestionJob(documentId, {
        organizationId: req.user.organizationId,
        ownerId: req.user.id,
      });
    } catch (enqueueErr) {
      // Revert document status to error since we couldn't queue the job
      await markError(documentId, req.user.organizationId);

      return res.status(503).json({
        error: {
          code: 'INGESTION_QUEUE_UNAVAILABLE',
          message:
            'Document marked as processing but ingestion job could not be queued. Redis may be unavailable.',
        },
      });
    }

    res.status(200).json({
      data: { documentId, status: 'processing' },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Internal: mark document indexed (called by ingestion worker).
 */
async function setIndexedController(req, res, next) {
  try {
    const { documentId, chunkCount } = req.body;
    const document = await markIndexed(
      documentId,
      req.user.organizationId,
      chunkCount ? parseInt(chunkCount, 10) : 0
    );

    res.status(200).json({
      data: { documentId, status: 'indexed', chunkCount },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Internal: mark document errored (called by ingestion worker).
 */
async function setErrorController(req, res, next) {
  try {
    const { documentId } = req.body;
    const document = await markError(documentId, req.user.organizationId);

    res.status(200).json({
      data: { documentId, status: 'error' },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  uploadController,
  listController,
  getController,
  updateController,
  deleteController,
  downloadUrlController,
  reprocessController,
  setProcessingController,
  setIndexedController,
  setErrorController,
};
