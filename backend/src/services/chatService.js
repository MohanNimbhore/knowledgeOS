/**
 * Chat Service - RAG pipeline orchestration for AI chat.
 *
 * Pipeline:
 * 1. Authenticate user (handled by middleware)
 * 2. Validate request (handled by Zod middleware)
 * 3. Resolve and authorize organization (handled by middleware)
 * 4. Generate query embedding (retrievalService)
 * 5. Retrieve relevant chunks (retrievalService)
 * 6. Build evidence context (contextBuilder)
 * 7. Build RAG messages (ragPrompt)
 * 8. Call configured OpenAI chat model (streaming)
 * 9. Stream generated answer
 * 10. Complete response
 */

const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');
const { retrieve } = require('./retrievalService');
const { buildContext } = require('./contextBuilder');
const { buildMessages } = require('../prompts/ragPrompt');
const { env } = require('../config/env');
const { openai } = require('./openaiClient');

/**
 * Validate chat request parameters.
 * @param {string} question - User question
 * @param {string} organizationId - Organization UUID
 * @throws {AppError} If parameters are invalid
 */
function validateChatRequest(question, organizationId) {
  if (typeof question !== 'string' || question.trim().length === 0) {
    throw new AppError('Question must be a non-empty string', 400, 'INVALID_QUESTION');
  }

  if (question.length > 2000) {
    throw new AppError('Question exceeds maximum length of 2000 characters', 400, 'QUESTION_TOO_LONG');
  }

  if (!organizationId) {
    throw new AppError('Organization context required', 400, 'MISSING_ORGANIZATION');
  }
}

/**
 * Execute the full RAG pipeline for a chat request.
 *
 * @param {Object} params - Chat parameters
 * @param {string} params.question - User question
 * @param {string} params.organizationId - Organization UUID (from auth)
 * @param {number} [params.topK=5] - Number of chunks to retrieve
 * @param {AbortSignal} [params.signal] - Optional abort signal for upstream cancellation
 * @returns {Promise<Object>} Result object with response text or empty evidence flag
 */
async function executeRAG(params) {
  const {
    question,
    organizationId,
    topK = 5,
    signal,
  } = params;

  validateChatRequest(question, organizationId);

  // Abort immediately if the client already disconnected before we started
  if (signal?.aborted) {
    throw new Error('Request aborted');
  }

  logger.info('Starting RAG pipeline', {
    organizationId,
    questionLength: question.length,
    topK,
  });

  // Step 1: Generate query embedding and retrieve chunks
  let chunks;
  try {
    chunks = await retrieve({
      query: question,
      organizationId,
      topK,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new Error('Request aborted');
    }
    logger.error('RAG retrieval failed', {
      organizationId,
      error: err.message,
    });
    throw new AppError('Failed to retrieve relevant documents', 500, 'RETRIEVAL_FAILED');
  }

  // Step 2: If no chunks retrieved, return insufficient-evidence response
  if (!chunks || chunks.length === 0) {
    logger.info('RAG retrieval returned no chunks', {
      organizationId,
      questionLength: question.length,
    });

    return {
      response: 'The available documents do not contain enough information to answer this question.',
      sources: [],
      emptyEvidence: true,
      truncated: false,
    };
  }

  // Step 3: Build evidence context from chunks
  const { context, sources, truncated } = buildContext(chunks);

  // Step 4: Build RAG messages
  const messages = buildMessages(context, question);

  logger.info('RAG context built', {
    organizationId,
    chunkCount: sources.length,
    totalTokens: buildContextTokenEstimate(context),
  });

  // Step 5: Call OpenAI chat model (streaming) with abort signal
  let stream;
  try {
    const createParams = {
      model: env.OPENAI_CHAT_MODEL,
      messages,
      stream: true,
      temperature: 0.3,
    };

    // Pass abort signal to OpenAI if available (SDK v4 supports signal)
    if (signal) {
      createParams.signal = signal;
    }

    stream = await openai.chat.completions.create(createParams);
  } catch (err) {
    if (signal?.aborted) {
      // Client disconnected during LLM call - abort silently
      throw new Error('Request aborted');
    }
    logger.error('OpenAI chat completion failed', {
      organizationId,
      error: err.message,
      model: env.OPENAI_CHAT_MODEL,
    });

    // Do not leak internal error details to client
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('Failed to generate response from AI provider', 500, 'LLM_ERROR');
  }

  return {
    stream,
    sources,
    emptyEvidence: false,
    truncated,
    signal,
  };
}

/**
 * Estimate context token count from formatted context string.
 * @param {string} context - Formatted context
 * @returns {number} Estimated token count
 */
function buildContextTokenEstimate(context) {
  return Math.ceil(context.length / 4);
}

/**
 * Consume an OpenAI stream and return the accumulated text.
 * Used when full-response mode is needed instead of SSE streaming.
 *
 * @param {Object} stream - OpenAI stream object
 * @returns {Promise<string>} Accumulated answer text
 */
async function consumeStream(stream) {
  let fullText = '';

  for await (const chunk of stream) {
    const content = chunk.choices?.[0]?.delta?.content || '';
    if (content) {
      fullText += content;
    }
  }

  return fullText;
}

/**
 * Incremental citation sanitizer that handles citations split across token boundaries.
 * Buffers text and only emits complete, validated citation markers.
 * Invalid citation markers are removed from the displayed answer.
 */
class CitationSanitizer {
  /**
   * @param {Array<Object>} sources - Valid sources from contextBuilder
   */
  constructor(sources) {
    this.validCitationIds = new Set(
      (sources || []).map((s) => s.citationId)
    );
    this.buffer = '';
    this.emittedText = '';
    this.invalidCitationsFound = new Set();
    this.hasIncompleteCitation = false;
  }

  /**
   * Check if a string ends with a partial citation marker (incomplete).
   * A partial marker looks like '[' followed by letters/digits at the end.
   * @param {string} text - Text to check
   * @returns {boolean} True if text ends with incomplete citation start
   */
  _endsWithPartialCitation(text) {
    // Match [S or [S1 or [S12 etc. at the end
    const partialRegex = /\[[A-Z]\d*$/;
    return partialRegex.test(text);
  }

  /**
   * Check if a string contains an unclosed bracket that might be a partial citation.
   * @param {string} text - Text to check
   * @returns {boolean} True if text ends with '[' or partial citation
   */
  _hasUnclosedBracket(text) {
    // Find the last '[' and check if there's no closing bracket after it
    const lastBracket = text.lastIndexOf('[');
    if (lastBracket === -1) return false;
    const afterBracket = text.slice(lastBracket);
    return !afterBracket.includes(']');
  }

  /**
   * Process incoming text and return safe text to emit.
   * Invalid citation markers are removed; valid ones are preserved.
   * Incomplete citations are buffered until more text arrives.
   *
   * @param {string} chunk - Incoming text chunk
   * @returns {string} Safe text to emit to client (may be empty if buffering)
   */
  process(chunk) {
    if (!chunk) return '';

    this.buffer += chunk;
    let output = '';

    // While we have text, try to process it
    // We need to be careful: if the buffer ends with a partial citation, we hold it back
    while (this.buffer.length > 0) {
      // Check if buffer ends with incomplete citation that we should hold back
      const partialRegex = /\[[A-Z]\d*$/;
      const match = this.buffer.match(partialRegex);

      if (match && match.index !== undefined) {
        // The buffer ends with a potential partial citation.
        // Hold back from the start of this partial marker
        const holdStart = match.index;
        const safePart = this.buffer.slice(0, holdStart);
        output += safePart;
        this.buffer = this.buffer.slice(holdStart);
        this.hasIncompleteCitation = true;
        break;
      }

      // Find all citation markers in the buffer
      const citationRegex = /\[([A-Z]\d+)\]/g;
      let lastIndex = 0;
      let processed = '';
      let citationMatch;

      while ((citationMatch = citationRegex.exec(this.buffer)) !== null) {
        const fullMatch = citationMatch[0];
        const citationId = `[${citationMatch[1]}]`;
        const index = citationMatch.index;

        // Add text before this citation
        processed += this.buffer.slice(lastIndex, index);

        if (this.validCitationIds.has(citationId)) {
          // Valid citation - keep it
          processed += fullMatch;
        } else {
          // Invalid citation - remove it (replace with empty)
          // Track it
          this.invalidCitationsFound.add(citationId);
          // Don't add anything - the citation marker is removed
        }

        lastIndex = citationRegex.lastIndex;
      }

      // Add remaining text after last citation
      processed += this.buffer.slice(lastIndex);

      // Check if there's an unclosed bracket that could be a citation prefix
      // (e.g. "[S" or "[" at the end). Only hold back when it looks like a
      // citation marker; literal brackets like "[" or "[ something" pass through.
      const lastBracket = processed.lastIndexOf('[');
      if (lastBracket !== -1 && !processed.slice(lastBracket).includes(']')) {
        const candidate = processed.slice(lastBracket);
        if (/^\[[A-Z]?\d*$/.test(candidate)) {
          output += processed.slice(0, lastBracket);
          this.buffer = candidate;
          this.hasIncompleteCitation = true;
          break;
        }
        // Not a citation prefix - emit as literal text
        output += processed;
        this.buffer = '';
        this.hasIncompleteCitation = false;
        break;
      }

      // All citations in the buffer are complete - output everything
      output += processed;
      this.buffer = '';
      this.hasIncompleteCitation = false;
      break;
    }

    this.emittedText += output;
    return output;
  }

  /**
   * Flush any remaining buffered text.
   * Incomplete citations at flush time are removed (they were incomplete/invalid).
   *
   * @returns {string} Remaining safe text to emit
   */
  flush() {
    if (!this.buffer) return '';

    // Remove any incomplete citation markers from the buffer
    let text = this.buffer;

    // Remove partial citation markers
    text = text.replace(/\[[A-Z]\d*$/g, '');

    // Also handle any remaining unclosed brackets that look like citations
    // Remove any [Sx] patterns that are still incomplete
    text = text.replace(/\[[A-Z]\d*\s*$/g, '');

    this.buffer = '';
    this.hasIncompleteCitation = false;
    this.emittedText += text;

    return text;
  }

  /**
   * Get the final sanitized answer (emitted text + flush buffer).
   * @returns {string} Complete sanitized answer
   */
  getSanitizedAnswer() {
    const remaining = this.flush();
    return this.emittedText + remaining;
  }

  /**
   * Get the validation summary.
   * @returns {Object} Validation result
   */
  getValidation() {
    return {
      valid: this.invalidCitationsFound.size === 0,
      validIds: [...this.validCitationIds].filter((id) => {
        // Only include citations that were actually used in the answer
        return this.emittedText.includes(id);
      }),
      invalidIds: [...this.invalidCitationsFound],
    };
  }
}

/**
 * Full-text citation validation (for post-stream verification).
 * Extracts [Sx] patterns from the answer and checks them against sources.
 *
 * @param {string} answer - Generated answer text
 * @param {Array<Object>} sources - Actual sources from contextBuilder
 * @returns {Object} Validation result with valid/invalid citation IDs
 */
function validateCitations(answer, sources) {
  if (!answer || typeof answer !== 'string') {
    return { valid: true, validIds: [], invalidIds: [] };
  }

  const validCitationIds = new Set(
    (sources || []).map((s) => s.citationId)
  );

  // Extract all [Sx] patterns from the answer
  const citedIds = new Set();
  const regex = /\[([A-Z]\d+)\]/g;
  let match;

  while ((match = regex.exec(answer)) !== null) {
    citedIds.add(`[${match[1]}]`);
  }

  const validIds = [...citedIds].filter((id) => validCitationIds.has(id));
  const invalidIds = [...citedIds].filter((id) => !validCitationIds.has(id));

  return {
    valid: invalidIds.length === 0,
    validIds,
    invalidIds,
  };
}

/**
 * Sanitize an error message for client response.
 * Never leaks internal details, stack traces, or API keys.
 *
 * @param {Error} err - Error object
 * @returns {string} Safe error message for client
 */
function sanitizeErrorMessage(err) {
  if (err instanceof AppError) {
    return err.message;
  }

  // Generic message for unexpected errors - never expose internal details
  return 'An error occurred while processing your request. Please try again.';
}

/**
 * Parse and validate topK parameter.
 * Accepts both number and string for backward compatibility.
 * Range: 1-20. Default: 5.
 *
 * @param {number|string|undefined} topK - Top K value
 * @returns {number} Validated topK
 * @throws {AppError} If topK is invalid
 */
function parseTopK(topK) {
  if (topK === undefined || topK === null || topK === '') {
    return 5;
  }

  let parsed;

  if (typeof topK === 'number') {
    parsed = topK;
  } else if (typeof topK === 'string') {
    // Strictly accept only positive integer strings (rejects "5.5", "abc", "-1", etc.)
    if (!/^\d+$/.test(topK)) {
      throw new AppError('topK must be an integer between 1 and 20', 400, 'INVALID_TOP_K');
    }
    parsed = parseInt(topK, 10);
  } else {
    throw new AppError('topK must be a number or numeric string', 400, 'INVALID_TOP_K');
  }

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
    throw new AppError('topK must be an integer between 1 and 20', 400, 'INVALID_TOP_K');
  }

  return parsed;
}

/**
 * Check if a request is being aborted (client disconnect).
 * @param {Object} req - Express request
 * @returns {boolean} True if client disconnected
 */
function isClientDisconnected(req) {
  if (!req) return false;

  const socketDisconnected = req.socket ? req.socket.destroyed : false;
  const destroyedBeforeComplete = req.destroyed && !req.complete;

  return Boolean(socketDisconnected || req.aborted || destroyedBeforeComplete);
}

module.exports = {
  executeRAG,
  consumeStream,
  validateCitations,
  sanitizeErrorMessage,
  isClientDisconnected,
  validateChatRequest,
  parseTopK,
  CitationSanitizer,
};