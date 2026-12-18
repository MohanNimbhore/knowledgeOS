/**
 * Semantic retrieval service.
 * Executes pgvector similarity search to find relevant document chunks
 * for a user query within their organization context.
 */

const { query } = require('../config/db');
const { env } = require('../config/env');
const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');
const { validateEmbedding } = require('./documentChunkStorage');
const { generateBatchEmbeddings } = require('./embeddingService');

const EXPECTED_DIMENSIONS = parseInt(env.EMBEDDING_DIMENSIONS, 10);
const DEFAULT_TOP_K = parseInt(env.RAG_TOP_K, 10);
const MAX_TOP_K = 20;

/**
 * Validate and normalize a search query.
 * @param {string} queryText - User search query
 * @returns {string} Normalized query
 * @throws {AppError} If query is invalid
 */
function validateQuery(queryText) {
  if (!queryText || typeof queryText !== 'string') {
    throw new AppError('Query must be a non-empty string', 400, 'INVALID_QUERY');
  }

  const normalized = queryText.trim();

  if (normalized.length === 0) {
    throw new AppError('Query cannot be empty', 400, 'INVALID_QUERY');
  }

  if (normalized.length > 2000) {
    throw new AppError('Query exceeds maximum length of 2000 characters', 400, 'QUERY_TOO_LONG');
  }

  return normalized;
}

/**
 * Validate topK parameter.
 * @param {number} topK - Number of results to return
 * @returns {number} Validated topK
 * @throws {AppError} If topK is invalid
 */
function validateTopK(topK) {
  const parsed = parseInt(topK, 10);
  if (isNaN(parsed) || parsed < 1) {
    throw new AppError('topK must be a positive integer', 400, 'INVALID_TOP_K');
  }
  if (parsed > MAX_TOP_K) {
    throw new AppError(`topK cannot exceed ${MAX_TOP_K}`, 400, 'INVALID_TOP_K');
  }
  return parsed;
}

/**
 * Generate a query embedding using the existing OpenAI integration.
 * @param {string} queryText - Search query
 * @returns {Promise<number[]>} Embedding vector
 */
async function generateQueryEmbedding(queryText) {
  const normalizedQuery = validateQuery(queryText);

  try {
    const result = await generateBatchEmbeddings([
      { content: normalizedQuery, chunkId: 'query' },
    ]);

    if (!result || result.length === 0) {
      throw new Error('No embedding returned from OpenAI');
    }

    const embedding = result[0].embedding;
    validateEmbedding(embedding, 'query');

    return embedding;
  } catch (err) {
    logger.error('Query embedding generation failed', {
      error: err.message,
      queryLength: normalizedQuery.length,
    });
    // Re-throw AppError directly, wrap other errors
    if (err instanceof AppError) {
      throw err;
    }
    throw new Error(`Query embedding failed: ${err.message}`);
  }
}

/**
 * Execute pgvector similarity search for relevant chunks.
 * Only returns chunks from indexed documents in the user's organization.
 *
 * @param {Object} params - Search parameters
 * @param {number[]} params.embedding - Query embedding vector
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {number} [params.topK=5] - Number of results to return
 * @returns {Promise<Array<{ chunkId: string, documentId: string, documentTitle: string, chunkText: string, pageNumber: number, similarityScore: number }>>}
 */
async function searchChunks({ embedding, organizationId, topK = DEFAULT_TOP_K }) {
  validateTopK(topK);
  validateEmbedding(embedding, 'query');

  const sql = `
    SELECT
      dc.id AS chunk_id,
      dc.document_id,
      d.title AS document_title,
      dc.chunk_text,
      dc.page_number,
      1 - (dc.embedding <=> $1::vector) AS similarity_score
    FROM document_chunks dc
    INNER JOIN documents d ON d.id = dc.document_id
    WHERE dc.organization_id = $2
      AND d.organization_id = $2
      AND d.deleted_at IS NULL
      AND d.status = 'indexed'
    ORDER BY dc.embedding <=> $1::vector
    LIMIT $3
  `;

  try {
    const res = await query(sql, [embedding, organizationId, topK]);

    return res.rows.map((row) => ({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      documentTitle: row.document_title,
      chunkText: row.chunk_text,
      pageNumber: row.page_number,
      similarityScore: parseFloat(row.similarity_score),
    }));
  } catch (err) {
    logger.error('Vector similarity search failed', {
      organizationId,
      topK,
      error: err.message,
    });
    // Re-throw AppError directly, wrap other errors
    if (err instanceof AppError) {
      throw err;
    }
    throw new Error(`Vector search failed: ${err.message}`);
  }
}

/**
 * High-level retrieval function: embed query and search.
 * @param {Object} params - Retrieval parameters
 * @param {string} params.query - User search query
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {number} [params.topK=5] - Number of results to return
 * @returns {Promise<Array<{ chunkId: string, documentId: string, documentTitle: string, chunkText: string, pageNumber: number, similarityScore: number }>>}
 */
async function retrieve({ query: queryText, organizationId, topK }) {
  if (!organizationId) {
    throw new AppError('Organization context required', 400, 'MISSING_ORGANIZATION');
  }

  const normalizedTopK = topK !== undefined ? validateTopK(topK) : DEFAULT_TOP_K;

  logger.info('Starting semantic retrieval', {
    organizationId,
    topK: normalizedTopK,
    queryLength: queryText?.length,
  });

  const embedding = await generateQueryEmbedding(queryText);

  const results = await searchChunks({
    embedding,
    organizationId,
    topK: normalizedTopK,
  });

  logger.info('Semantic retrieval complete', {
    organizationId,
    resultCount: results.length,
    topK: normalizedTopK,
  });

  return results;
}

module.exports = {
  retrieve,
  searchChunks,
  generateQueryEmbedding,
  validateQuery,
  validateTopK,
  DEFAULT_TOP_K,
  MAX_TOP_K,
  EXPECTED_DIMENSIONS,
};