/**
 * Document ingestion worker process.
 *
 * This is a SEPARATE process from the Express API server.
 * It connects to Redis, creates a BullMQ Worker for the
 * `document-ingestion` queue, and processes `ingest-document` jobs.
 *
 * Pipeline at this stage:
 *   S3 document → Parser → Text Chunker → Embedding Generation → pgvector Storage
 *
 * Vector search / RAG retrieval is implemented in subsequent tasks.
 */

const { Worker } = require('bullmq');
const { connectRedis } = require('../lib/redis');
const { getQueueName } = require('../lib/queue');
const { logger } = require('../lib/logger');
const {
  getDocumentById,
  updateStatus,
  validateStatusTransition,
} = require('../models/document');
const {
  parseDocumentFromS3,
} = require('../services/documentParser');
const {
  chunkDocumentPages,
  DEFAULT_CHUNK_SIZE_TOKENS,
  DEFAULT_CHUNK_OVERLAP_TOKENS,
} = require('../services/textChunker');
const {
  generateEmbeddingsForChunks,
} = require('../services/embeddingService');
const {
  storeDocumentChunks,
  verifyAllChunksStored,
} = require('../services/documentChunkStorage');

const QUEUE_NAME = getQueueName();

/**
 * Error types that should NOT be retried (permanent failures).
 * These indicate the job will never succeed on retry.
 */
const PERMANENT_ERROR_CODES = [
  'UNSUPPORTED_FILE_TYPE',
  'FILE_TOO_LARGE',
  'EMPTY_FILE',
  'S3_OBJECT_NOT_FOUND',
  'INVALID_EMBEDDING_FORMAT',
  'INVALID_EMBEDDING_DIMENSIONS',
  'INVALID_EMBEDDING_VALUE',
  'DOCUMENT_NOT_FOUND',
  'INVALID_STATUS_TRANSITION',
];

/**
 * Determine if an error is retryable based on its message or code.
 * @param {Error} err - The error object
 * @returns {boolean} True if the error is retryable
 */
function isRetryableError(err) {
  if (!err) return true;

  const message = err.message || '';
  const code = err.code || '';

  // Permanent errors are never retried
  if (PERMANENT_ERROR_CODES.includes(code)) {
    return false;
  }

  // Rate limits and timeouts are retryable
  if (
    message.includes('rate_limit') ||
    message.includes('429') ||
    message.includes('timeout') ||
    message.includes('ETIMEDOUT') ||
    err.code === 'ETIMEDOUT'
  ) {
    return true;
  }

  // S3 and DB connection errors are retryable
  if (
    message.includes('ECONNREFUSED') ||
    message.includes('ECONNRESET') ||
    message.includes('ENOTFOUND') ||
    message.includes('Connection terminated')
  ) {
    return true;
  }

  // Default: retryable ( BullMQ will handle based on attempts )
  return true;
}

/**
 * Process an ingestion job: parse, chunk, embed, and store document chunks.
 *
 * Steps:
 * 1. Look up document metadata (org-scoped)
 * 2. Download file from S3
 * 3. Parse document text with page metadata
 * 4. Chunk text into token-based chunks
 * 5. Generate embeddings for chunks
 * 6. Store chunks with embeddings in pgvector
 * 7. Mark document as indexed only after all chunks stored
 *
 * @param {import('bullmq').Job} job - BullMQ job
 * @returns {Promise<Object>} Job result with storage info
 */
async function processIngestionJob(job) {
  const { documentId } = job.data;

  logger.info('Processing ingestion job', {
    documentId,
    jobId: job.id,
    queue: QUEUE_NAME,
    attempt: job.attemptsMade + 1,
  });

  // Step 1: Look up document metadata
  const { organizationId } = job.data;

  const document = await getDocumentById(documentId, organizationId);
  if (!document) {
    // Permanent error: document doesn't exist, won't be found on retry
    const permanentErr = new Error(
      `Document not found: ${documentId} in organization ${organizationId}`
    );
    permanentErr.code = 'DOCUMENT_NOT_FOUND';
    throw permanentErr;
  }

  const currentStatus = document.status;

  logger.info('Document found for processing', {
    documentId,
    fileName: document.file_name,
    mimeType: document.mime_type,
    s3Key: document.s3_key,
    organizationId,
    currentStatus,
  });

  // Validate transition to processing
  if (!validateStatusTransition(currentStatus, 'processing')) {
    const permErr = new Error(
      `Invalid status transition from '${currentStatus}' to 'processing'`
    );
    permErr.code = 'INVALID_STATUS_TRANSITION';
    throw permErr;
  }

  // Mark document as processing
  await updateStatus(
    documentId,
    organizationId,
    'processing',
    undefined,
    currentStatus
  );

  try {
    // Step 2-4: Download from S3, parse, and chunk
    const parseResult = await parseDocumentFromS3({
      s3Key: document.s3_key,
      s3Bucket: document.s3_bucket,
      fileName: document.file_name,
      mimeType: document.mime_type,
    });

    // Step 5: Chunk the parsed text
    const chunks = await chunkDocumentPages({
      documentId,
      pages: parseResult.pages,
      chunkSizeTokens: parseInt(
        process.env.CHUNK_SIZE_TOKENS ||
          String(DEFAULT_CHUNK_SIZE_TOKENS),
        10
      ),
      chunkOverlapTokens: parseInt(
        process.env.CHUNK_OVERLAP_TOKENS ||
          String(DEFAULT_CHUNK_OVERLAP_TOKENS),
        10
      ),
    });

    logger.info('Document parsed and chunked', {
      documentId,
      totalPages: parseResult.totalPages,
      totalCharacters: parseResult.totalCharacters,
      chunkCount: chunks.length,
      queue: QUEUE_NAME,
    });

    // Step 6: Generate embeddings for chunks
    const embeddingResult = await generateEmbeddingsForChunks(chunks, {
      batchSize: parseInt(process.env.EMBEDDING_BATCH_SIZE || '100', 10),
      maxRetries: 3,
      baseDelayMs: 1000,
    });

    logger.info('Document embedding generation complete', {
      documentId,
      totalChunks: chunks.length,
      embeddedChunks: embeddingResult.totalSuccessful,
      failedChunks: embeddingResult.totalFailed,
      queue: QUEUE_NAME,
    });

    // ALL-OR-NOTHING: Require ALL chunks to be successfully embedded
    if (embeddingResult.totalFailed > 0) {
      logger.warn('Document has failed embeddings - marking as error', {
        documentId,
        totalChunks: chunks.length,
        successful: embeddingResult.totalSuccessful,
        failed: embeddingResult.totalFailed,
        failedDetails: embeddingResult.failed,
        queue: QUEUE_NAME,
      });

      await updateStatus(
        documentId,
        organizationId,
        'error',
        undefined,
        'processing'
      );

      return {
        documentId,
        status: 'error',
        message: 'Document ingestion failed: some chunks could not be embedded',
        parsing: {
          totalPages: parseResult.totalPages,
          totalCharacters: parseResult.totalCharacters,
        },
        chunking: {
          totalChunks: chunks.length,
        },
        embedding: {
          totalSuccessful: embeddingResult.totalSuccessful,
          totalFailed: embeddingResult.totalFailed,
          failedChunks: embeddingResult.failed,
        },
        storage: {
          stored: 0,
          allStored: false,
        },
        chunks: embeddingResult.successful,
      };
    }

    // Step 7: Store embedded chunks in pgvector (all chunks embedded successfully)
    const embeddedChunks = embeddingResult.successful;

    let storageResult = { stored: 0 };
    let allStored = false;

    if (embeddedChunks.length > 0) {
      storageResult = await storeDocumentChunks({
        documentId,
        organizationId,
        chunks: embeddedChunks,
      });

      // Verify all expected chunks were stored (compare against total chunks)
      allStored = await verifyAllChunksStored(
        documentId,
        organizationId,
        chunks.length  // Total expected chunks, not just embedded
      );

      logger.info('Document chunks stored in pgvector', {
        documentId,
        storedCount: storageResult.stored,
        expectedCount: chunks.length,
        allStored,
        queue: QUEUE_NAME,
      });
    } else {
      // No chunks generated (empty document) - this is an error state for ingestion
      logger.warn('No chunks generated from document - marking as error', {
        documentId,
        totalPages: parseResult.totalPages,
        totalCharacters: parseResult.totalCharacters,
        queue: QUEUE_NAME,
      });

      await updateStatus(
        documentId,
        organizationId,
        'error',
        undefined,
        'processing'
      );

      return {
        documentId,
        status: 'error',
        message: 'Document ingestion failed: no chunks generated from document',
        parsing: {
          totalPages: parseResult.totalPages,
          totalCharacters: parseResult.totalCharacters,
        },
        chunking: {
          totalChunks: 0,
        },
        embedding: {
          totalSuccessful: 0,
          totalFailed: 0,
          failedChunks: [],
        },
        storage: {
          stored: 0,
          allStored: false,
        },
        chunks: [],
      };
    }

    // Step 8: Mark document as indexed only if ALL chunks stored successfully
    if (allStored) {
      await updateStatus(
        documentId,
        organizationId,
        'indexed',
        chunks.length,  // Store total chunk count
        'processing'
      );
      logger.info('Document marked as indexed', {
        documentId,
        chunkCount: chunks.length,
        queue: QUEUE_NAME,
      });
    } else {
      // Storage verification failed - mark as error
      await updateStatus(
        documentId,
        organizationId,
        'error',
        undefined,
        'processing'
      );
      logger.warn('Document marked as error - not all chunks stored', {
        documentId,
        storedCount: storageResult.stored,
        expectedCount: chunks.length,
        queue: QUEUE_NAME,
      });
    }

    return {
      documentId,
      status: allStored ? 'indexed' : 'error',
      message:
        'Document parsed, chunked, embedded, and stored in pgvector.',
      parsing: {
        totalPages: parseResult.totalPages,
        totalCharacters: parseResult.totalCharacters,
      },
      chunking: {
        totalChunks: chunks.length,
      },
      embedding: {
        totalSuccessful: embeddingResult.totalSuccessful,
        totalFailed: embeddingResult.totalFailed,
        failedChunks: embeddingResult.failed,
      },
      storage: {
        stored: storageResult.stored,
        allStored,
      },
      chunks: embeddedChunks,
    };
  } catch (err) {
    // Determine if this is a retryable or permanent error
    const retryable = isRetryableError(err);

    logger.error('Ingestion job processing error', {
      documentId,
      jobId: job.id,
      retryable,
      error: err.message,
      code: err.code,
      attempt: job.attemptsMade + 1,
    });

    // If permanent error or no retries left, mark document as error
    if (!retryable || job.attemptsMade + 1 >= (job.opts.attempts || 3)) {
      try {
        await updateStatus(
          documentId,
          organizationId,
          'error',
          undefined,
          currentStatus
        );
        logger.warn('Document marked as error due to processing failure', {
          documentId,
          error: err.message,
          code: err.code,
          retryable,
          queue: QUEUE_NAME,
        });
      } catch (updateErr) {
        logger.error('Failed to mark document as error', {
          documentId,
          error: updateErr.message,
        });
      }
    }

    // Re-throw so BullMQ can handle retries for retryable errors
    throw err;
  }
}

/**
 * Start the BullMQ worker.
 * @returns {Promise<void>}
 */
async function startWorker() {
  const connection = await connectRedis();

  const worker = new Worker(
    QUEUE_NAME,
    processIngestionJob,
    {
      connection,
      concurrency: parseInt(process.env.BULLMQ_CONCURRENCY || '2', 10),
    }
  );

  worker.on('completed', (job, result) => {
    logger.info('Ingestion job completed', {
      documentId: job.data.documentId,
      jobId: job.id,
      queue: QUEUE_NAME,
      storage: result.storage,
      embedding: result.embedding,
    });
  });

  worker.on('failed', (job, err) => {
    logger.error('Ingestion job failed', {
      documentId: job ? job.data.documentId : 'unknown',
      jobId: job ? job.id : 'unknown',
      queue: QUEUE_NAME,
      error: err.message,
      code: err.code,
      attemptsMade: job ? job.attemptsMade : 0,
      maxAttempts: job ? job.opts.attempts : 0,
    });
  });

  worker.on('error', (err) => {
    logger.error('Worker error', {
      queue: QUEUE_NAME,
      error: err.message,
    });
  });

  logger.info('Document ingestion worker started', {
    queue: QUEUE_NAME,
    concurrency: parseInt(process.env.BULLMQ_CONCURRENCY || '2', 10),
  });

  // Graceful shutdown
  async function shutdown(signal) {
    logger.info(`Received ${signal}. Shutting down worker...`);
    try {
      await worker.close();
      await connection.quit();
      logger.info('Worker shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error('Error during worker shutdown', { error: err.message });
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Export for tests; only auto-start when executed directly (not when required).
module.exports = {
  isRetryableError,
  PERMANENT_ERROR_CODES,
  processIngestionJob,
};

if (require.main === module) {
  startWorker().catch((err) => {
    logger.error('Failed to start worker', { error: err.message });
    process.exit(1);
  });
}
