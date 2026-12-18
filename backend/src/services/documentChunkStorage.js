/**
 * Document chunk storage service.
 * Stores parsed, chunked, and embedded document chunks in PostgreSQL with pgvector.
 * All queries are organization-scoped for multi-tenant isolation.
 */

const { query, getClient } = require('../config/db');
const { AppError } = require('../middleware/errorHandler');
const { logger } = require('../lib/logger');

const EXPECTED_DIMENSIONS = 1536;

/**
 * Validate that an embedding vector has the expected dimensions
 * and contains only finite numeric values.
 *
 * @param {number[]} embedding - Embedding vector
 * @param {string} chunkId - Chunk identifier (for error messages)
 * @throws {AppError} If validation fails
 */
function validateEmbedding(embedding, chunkId) {
  if (!Array.isArray(embedding)) {
    throw new AppError(
      `Embedding for chunk ${chunkId} is not an array`,
      500,
      'INVALID_EMBEDDING_FORMAT'
    );
  }

  if (embedding.length !== EXPECTED_DIMENSIONS) {
    throw new AppError(
      `Embedding for chunk ${chunkId} has ${embedding.length} dimensions, expected ${EXPECTED_DIMENSIONS}`,
      500,
      'INVALID_EMBEDDING_DIMENSIONS'
    );
  }

  for (let i = 0; i < embedding.length; i++) {
    const value = embedding[i];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new AppError(
        `Embedding for chunk ${chunkId} has non-finite value at index ${i}`,
        500,
        'INVALID_EMBEDDING_VALUE'
      );
    }
  }
}

/**
 * Format a PostgreSQL vector literal from a number array.
 * Uses parameterized query syntax to prevent SQL injection.
 *
 * @param {number[]} embedding - Embedding vector
 * @returns {string} PostgreSQL vector literal placeholder ($n)
 */
function embeddingPlaceholder(paramIndex) {
  return `$${paramIndex}::vector`;
}

/**
 * Store document chunks with embeddings in a single transaction.
 * Deletes any existing chunks for the document first (reprocessing safety),
 * then bulk inserts all new chunks.
 *
 * @param {Object} params - Storage parameters
 * @param {string} params.documentId - Document UUID
 * @param {string} params.organizationId - Organization UUID (verified from DB)
 * @param {Array<{ id: string, documentId: string, chunkIndex: number, content: string, tokenCount: number, page: number, embedding: number[] }>} params.chunks - Chunks with embeddings
 * @returns {Promise<{ stored: number, documentId: string }>}
 */
async function storeDocumentChunks({ documentId, organizationId, chunks }) {
  if (!chunks || chunks.length === 0) {
    return { stored: 0, documentId };
  }

  // Validate all embeddings before starting the transaction
  for (const chunk of chunks) {
    validateEmbedding(chunk.embedding, chunk.id);
  }

  const client = await getClient();

  try {
    await client.query('BEGIN');

    // Step 1: Delete existing chunks for this document (reprocessing safety)
    await client.query(
      'DELETE FROM document_chunks WHERE document_id = $1 AND organization_id = $2',
      [documentId, organizationId]
    );

    // Step 2: Bulk insert all chunks
    const values = [];
    const valuePlaceholders = [];
    let paramIndex = 1;

    for (const chunk of chunks) {
      // Each chunk: id, document_id, organization_id, chunk_index, chunk_text,
      // embedding, page_number, token_count
      valuePlaceholders.push(
        `($${paramIndex}, $${paramIndex + 1}, $${paramIndex + 2}, ` +
        `$${paramIndex + 3}, $${paramIndex + 4}, $${paramIndex + 5}::vector, ` +
        `$${paramIndex + 6}, $${paramIndex + 7})`
      );

      values.push(
        chunk.id,
        documentId,
        organizationId,
        chunk.chunkIndex,
        chunk.content,
        chunk.embedding, // Will be cast to vector via placeholder
        chunk.page,
        chunk.tokenCount
      );

      paramIndex += 8;
    }

    const insertSql = `
      INSERT INTO document_chunks (
        id, document_id, organization_id, chunk_index, chunk_text,
        embedding, page_number, token_count
      )
      VALUES ${valuePlaceholders.join(', ')}
      RETURNING id, document_id, chunk_index
    `;

    const res = await client.query(insertSql, values);

    await client.query('COMMIT');

    logger.info('Document chunks stored', {
      documentId,
      organizationId,
      chunkCount: res.rowCount,
    });

    return {
      stored: res.rowCount,
      documentId,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('Failed to store document chunks', {
      documentId,
      organizationId,
      error: err.message,
    });
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Delete all chunks belonging to a document.
 * Used during document deletion or reprocessing cleanup.
 *
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<number>} Number of chunks deleted
 */
async function deleteDocumentChunks(documentId, organizationId) {
  const res = await query(
    'DELETE FROM document_chunks WHERE document_id = $1 AND organization_id = $2',
    [documentId, organizationId]
  );

  logger.info('Document chunks deleted', {
    documentId,
    organizationId,
    deletedCount: res.rowCount,
  });

  return res.rowCount;
}

/**
 * Get the chunk count for a document.
 *
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<number>} Chunk count
 */
async function getDocumentChunkCount(documentId, organizationId) {
  const res = await query(
    'SELECT COUNT(*) FROM document_chunks WHERE document_id = $1 AND organization_id = $2',
    [documentId, organizationId]
  );

  return parseInt(res.rows[0].count, 10);
}

/**
 * Verify that all chunks for a document have been stored.
 * Checks that the stored count matches the expected count.
 *
 * @param {string} documentId - Document UUID
 * @param {string} organizationId - Organization UUID
 * @param {number} expectedCount - Expected chunk count
 * @returns {Promise<boolean>} True if all chunks stored
 */
async function verifyAllChunksStored(documentId, organizationId, expectedCount) {
  const actualCount = await getDocumentChunkCount(documentId, organizationId);
  return actualCount === expectedCount;
}

module.exports = {
  storeDocumentChunks,
  deleteDocumentChunks,
  getDocumentChunkCount,
  verifyAllChunksStored,
  validateEmbedding,
  EXPECTED_DIMENSIONS,
};
