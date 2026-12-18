/**
 * OpenAI embedding generation service.
 * Generates embeddings for document chunks using text-embedding-3-small.
 * Supports batch processing, rate-limit handling, and exponential backoff.
 */

const { OpenAI } = require('openai');
const { env } = require('../config/env');
const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');

const openai = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
});

const EMBEDDING_MODEL = env.OPENAI_EMBEDDING_MODEL;
const EXPECTED_DIMENSIONS = parseInt(env.EMBEDDING_DIMENSIONS, 10);
const DEFAULT_BATCH_SIZE = parseInt(env.EMBEDDING_BATCH_SIZE, 10);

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
 * Generate embeddings for a batch of text chunks.
 *
 * @param {Array<{ content: string, chunkId: string }>} chunks - Chunks to embed
 * @returns {Promise<Array<{ chunkId: string, embedding: number[] }>>} Embeddings with chunk metadata
 */
async function generateBatchEmbeddings(chunks) {
  if (!chunks || chunks.length === 0) {
    return [];
  }

  // Filter out empty chunks
  const validChunks = chunks.filter(
    (c) => c.content && c.content.trim().length > 0
  );

  if (validChunks.length === 0) {
    return [];
  }

  const texts = validChunks.map((c) => c.content);

  try {
    const response = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      input: texts,
    });

    const embeddings = [];

    for (let i = 0; i < response.data.length; i++) {
      const item = response.data[i];
      const chunkId = validChunks[i].chunkId;

      validateEmbedding(item.embedding, chunkId);

      embeddings.push({
        chunkId,
        embedding: item.embedding,
      });
    }

    return embeddings;
  } catch (err) {
    // Re-throw with context for the caller to handle retry/backoff
    throw new Error(`OpenAI embedding batch failed: ${err.message}`);
  }
}

/**
 * Generate embeddings for all chunks in configurable batches.
 * Handles OpenAI rate limits and retryable errors with exponential backoff.
 * Preserves chunk order.
 *
 * @param {Array<{ id: string, content: string, documentId: string, chunkIndex: number, page: number, tokenCount: number }>} chunks - All chunks
 * @param {Object} [options] - Options
 * @param {number} [options.batchSize] - Batch size (default from env)
 * @param {number} [options.maxRetries=3] - Max retry attempts
 * @param {number} [options.baseDelayMs=1000] - Base delay for exponential backoff
 * @returns {Promise<Array<{ chunkId: string, documentId: string, chunkIndex: number, page: number, tokenCount: number, embedding: number[] }>>} Chunks with embeddings
 */
async function generateEmbeddingsForChunks(chunks, options = {}) {
  const {
    batchSize = DEFAULT_BATCH_SIZE,
    maxRetries = 3,
    baseDelayMs = 1000,
  } = options;

  const emptyResult = {
    successful: [],
    failed: [],
    totalRequested: 0,
    totalSuccessful: 0,
    totalFailed: 0,
  };

  if (!chunks || chunks.length === 0) {
    return emptyResult;
  }

  // Filter out chunks with empty content (do not generate embeddings for them)
  const chunksToEmbed = chunks.filter(
    (c) => c.content && c.content.trim().length > 0
  );

  if (chunksToEmbed.length === 0) {
    return emptyResult;
  }

  const results = [];
  let failedChunks = [];

  for (let i = 0; i < chunksToEmbed.length; i += batchSize) {
    const batch = chunksToEmbed.slice(i, i + batchSize);
    const batchNumber = Math.floor(i / batchSize) + 1;
    const totalBatches = Math.ceil(chunksToEmbed.length / batchSize);

    logger.info('Processing embedding batch', {
      batch: batchNumber,
      totalBatches,
      chunkCount: batch.length,
    });

    let lastError = null;
    let success = false;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const batchEmbeddings = await generateBatchEmbeddings(batch);

        // Map embeddings back to chunks with full metadata
        for (let j = 0; j < batch.length; j++) {
          const chunk = batch[j];
          const embeddingItem = batchEmbeddings.find(
            (e) => e.chunkId === chunk.id
          );

          if (!embeddingItem) {
            throw new Error(
              `Missing embedding for chunk ${chunk.id} in batch response`
            );
          }

          results.push({
            chunkId: chunk.id,
            documentId: chunk.documentId,
            chunkIndex: chunk.chunkIndex,
            page: chunk.page,
            tokenCount: chunk.tokenCount,
            embedding: embeddingItem.embedding,
          });
        }

        success = true;
        break;
      } catch (err) {
        lastError = err;

        const isRateLimit =
          err.message &&
          (err.message.includes('rate_limit') ||
            err.message.includes('429') ||
            err.status === 429);

        const isTimeout =
          err.message &&
          (err.message.includes('timeout') ||
            err.message.includes('ETIMEDOUT') ||
            err.code === 'ETIMEDOUT');

        const isRetryable = isRateLimit || isTimeout;

        if (!isRetryable || attempt === maxRetries) {
          break;
        }

        // Exponential backoff: baseDelay * 2^attempt
        const delayMs = baseDelayMs * Math.pow(2, attempt);
        logger.warn('Embedding batch retryable error, backing off', {
          batch: batchNumber,
          attempt: attempt + 1,
          maxRetries,
          delayMs,
          error: err.message,
        });

        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    if (!success) {
      logger.error('Embedding batch failed after all retries', {
        batch: batchNumber,
        totalBatches,
        error: lastError ? lastError.message : 'Unknown error',
      });

      // Record failed chunks without discarding them silently
      for (const chunk of batch) {
        failedChunks.push({
          chunkId: chunk.id,
          documentId: chunk.documentId,
          chunkIndex: chunk.chunkIndex,
          page: chunk.page,
          tokenCount: chunk.tokenCount,
          error: lastError ? lastError.message : 'Unknown error',
          embedding: null,
        });
      }
    }
  }

  return {
    successful: results,
    failed: failedChunks,
    totalRequested: chunksToEmbed.length,
    totalSuccessful: results.length,
    totalFailed: failedChunks.length,
  };
}

module.exports = {
  generateEmbeddingsForChunks,
  generateBatchEmbeddings,
  validateEmbedding,
  EMBEDDING_MODEL,
  EXPECTED_DIMENSIONS,
  DEFAULT_BATCH_SIZE,
};
