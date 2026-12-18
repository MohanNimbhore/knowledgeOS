/**
 * Context Builder Service.
 * Formats retrieved document chunks into structured evidence context for RAG prompts.
 * Assigns stable citation identifiers and enforces context size limits.
 */

const { env } = require('../config/env');
const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');

const MAX_CONTEXT_TOKENS = parseInt(env.RAG_MAX_CONTEXT_TOKENS, 10) || 4000;
const DEFAULT_CITATION_PREFIX = 'S';

/**
 * Validate a single retrieved chunk has required structure.
 * @param {Object} chunk - Retrieved chunk
 * @param {number} index - Chunk index (for error messages)
 * @throws {AppError} If chunk structure is invalid
 */
function validateChunk(chunk, index) {
  if (!chunk || typeof chunk !== 'object') {
    throw new AppError(
      `Chunk at index ${index} is not a valid object`,
      500,
      'INVALID_CHUNK_STRUCTURE'
    );
  }

  const requiredFields = ['chunkId', 'documentId', 'documentTitle', 'chunkText'];
  for (const field of requiredFields) {
    if (chunk[field] === undefined || chunk[field] === null) {
      throw new AppError(
        `Chunk at index ${index} missing required field: ${field}`,
        500,
        'INVALID_CHUNK_STRUCTURE'
      );
    }
    if (typeof chunk[field] !== 'string' && field !== 'pageNumber') {
      throw new AppError(
        `Chunk at index ${index} field ${field} must be a string`,
        500,
        'INVALID_CHUNK_STRUCTURE'
      );
    }
  }

  if (chunk.pageNumber !== undefined && chunk.pageNumber !== null) {
    if (typeof chunk.pageNumber !== 'number' || !Number.isInteger(chunk.pageNumber)) {
      throw new AppError(
        `Chunk at index ${index} pageNumber must be an integer`,
        500,
        'INVALID_CHUNK_STRUCTURE'
      );
    }
  }

  if (typeof chunk.chunkText !== 'string' || chunk.chunkText.trim().length === 0) {
    throw new AppError(
      `Chunk at index ${index} chunkText must be a non-empty string`,
      500,
      'INVALID_CHUNK_STRUCTURE'
    );
  }
}

/**
 * Deduplicate chunks by chunkId, keeping the first occurrence.
 * @param {Array<Object>} chunks - Retrieved chunks
 * @returns {Array<Object>} Deduplicated chunks
 */
function deduplicateChunks(chunks) {
  const seen = new Set();
  const unique = [];

  for (const chunk of chunks) {
    if (!seen.has(chunk.chunkId)) {
      seen.add(chunk.chunkId);
      unique.push(chunk);
    }
  }

  return unique;
}

/**
 * Estimate token count for a text string (rough approximation: 1 token ≈ 4 chars).
 * @param {string} text - Text to estimate
 * @returns {number} Estimated token count
 */
function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

/**
 * Build evidence context from retrieved chunks.
 * @param {Array<Object>} chunks - Retrieved chunks from retrievalService
 * @param {Object} [options] - Options
 * @param {number} [options.maxTokens=MAX_CONTEXT_TOKENS] - Maximum context tokens
 * @param {string} [options.citationPrefix=DEFAULT_CITATION_PREFIX] - Citation ID prefix
 * @returns {Object} Formatted context and source metadata
 */
function buildContext(chunks, options = {}) {
  const {
    maxTokens = MAX_CONTEXT_TOKENS,
    citationPrefix = DEFAULT_CITATION_PREFIX,
  } = options;

  if (!chunks || chunks.length === 0) {
    logger.info('No chunks provided to context builder');
    return {
      context: '',
      sources: [],
      totalTokens: 0,
      truncated: false,
    };
  }

  const validatedChunks = [];
  for (let i = 0; i < chunks.length; i++) {
    validateChunk(chunks[i], i);
    validatedChunks.push(chunks[i]);
  }

  const uniqueChunks = deduplicateChunks(validatedChunks);

  if (uniqueChunks.length !== validatedChunks.length) {
    logger.warn('Duplicate chunks removed during context building', {
      originalCount: validatedChunks.length,
      uniqueCount: uniqueChunks.length,
    });
  }

  const sources = [];
  const contextParts = [];
  let totalTokens = 0;
  let truncated = false;

  for (let i = 0; i < uniqueChunks.length; i++) {
    const chunk = uniqueChunks[i];
    const citationId = `${citationPrefix}${i + 1}`;

    const excerpt = chunk.chunkText.trim();

    const contextEntry = `[${citationId}] ${excerpt}`;
    const entryTokens = estimateTokens(contextEntry);

    if (totalTokens + entryTokens > maxTokens) {
      truncated = true;
      logger.warn('Context size limit reached, truncating', {
        maxTokens,
        currentTokens: totalTokens,
        entryTokens,
        chunksUsed: i,
        totalChunks: uniqueChunks.length,
      });
      break;
    }

    const sourceEntry = {
      citationId: `[${citationId}]`,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      chunkId: chunk.chunkId,
      pageNumber: chunk.pageNumber ?? null,
      relevantExcerpt: excerpt,
    };
    sources.push(sourceEntry);

    contextParts.push(contextEntry);
    totalTokens += entryTokens;
  }

  const context = contextParts.join('\n\n');

  logger.info('Context built', {
    chunkCount: sources.length,
    totalTokens,
    truncated,
    maxTokens,
  });

  return {
    context,
    sources,
    totalTokens,
    truncated,
  };
}

/**
 * Build a minimal context for debugging or logging.
 * @param {Array<Object>} chunks - Retrieved chunks
 * @returns {Object} Minimal context info
 */
function buildMinimalContext(chunks) {
  if (!chunks || chunks.length === 0) {
    return { context: '', sources: [] };
  }

  const sources = chunks.map((chunk, index) => ({
    citationId: `[${DEFAULT_CITATION_PREFIX}${index + 1}]`,
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    chunkId: chunk.chunkId,
    pageNumber: chunk.pageNumber ?? null,
    relevantExcerpt: chunk.chunkText.trim().slice(0, 200),
  }));

  const context = sources
    .map((s) => `${s.citationId} ${s.relevantExcerpt}`)
    .join('\n\n');

  return { context, sources };
}

module.exports = {
  buildContext,
  buildMinimalContext,
  validateChunk,
  deduplicateChunks,
  estimateTokens,
  MAX_CONTEXT_TOKENS,
  DEFAULT_CITATION_PREFIX,
};