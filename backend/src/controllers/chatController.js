/**
 * Chat Controller - SSE streaming endpoint for AI chat.
 *
 * POST /api/chat/stream
 *
 * Response events:
 * - token: incremental answer text (with invalid citations removed)
 * - sources: structured sources from contextBuilder
 * - done: successful completion
 * - error: safe error information
 */

const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');
const {
  executeRAG,
  validateCitations,
  sanitizeErrorMessage,
  isClientDisconnected,
  parseTopK,
  CitationSanitizer,
} = require('../services/chatService');
const conversationService = require('../services/conversationService');

/**
 * Send an SSE event to the client.
 * @param {import('express').Response} res - Express response
 * @param {string} event - Event name
 * @param {Object} data - Event data
 */
function sendSSEEvent(res, event, data) {
  try {
    const json = JSON.stringify(data);
    res.write(`event: ${event}\ndata: ${json}\n\n`);
  } catch (err) {
    logger.error('Failed to write SSE event', { event, error: err.message });
  }
}

/**
 * Send an SSE error event.
 * @param {import('express').Response} res - Express response
 * @param {string} code - Error code
 * @param {string} message - Safe error message
 */
function sendSSEError(res, code, message) {
  sendSSEEvent(res, 'error', { code, message });
}

/**
 * Stream chat response via Server-Sent Events.
 *
 * POST /api/chat/stream
 *
 * Expected request body:
 * {
 *   "question": "string (required)",
 *   "topK": "number or numeric string (optional, default 5, range 1-20)",
 *   "conversationId": "UUID (optional, existing conversation to continue)"
 * }
 *
 * Note: organizationId comes from the authenticated JWT, NOT the request body.
 * When conversationId is omitted, a new conversation is created and the turn is
 * persisted atomically on successful completion.
 */
async function streamChatController(req, res) {
  const { question, topK, conversationId } = req.body;
  const organizationId = req.user.organizationId;
  const userId = req.user.id;

  if (!organizationId) {
    return res.status(403).json({
      error: {
        code: 'NO_ORGANIZATION',
        message: 'No active organization',
      },
    });
  }

  // Validate request before streaming
  if (typeof question !== 'string' || question.trim().length === 0) {
    return res.status(400).json({
      error: {
        code: 'INVALID_QUESTION',
        message: 'Question must be a non-empty string',
      },
    });
  }

  if (question.length > 2000) {
    return res.status(400).json({
      error: {
        code: 'QUESTION_TOO_LONG',
        message: 'Question exceeds maximum length of 2000 characters',
      },
    });
  }

  // Parse and validate topK (accepts number or string, default 5, range 1-20)
  let parsedTopK;
  try {
    parsedTopK = parseTopK(topK);
  } catch (err) {
    return res.status(400).json({
      error: {
        code: err.code || 'INVALID_TOP_K',
        message: err.message,
      },
    });
  }

  // If resuming an existing conversation, verify ownership/org BEFORE streaming
  // so invalid IDs fail fast with a JSON 404 (before any SSE headers are sent).
  if (conversationId) {
    const existing = await conversationService.getConversation({
      conversationId,
      organizationId,
      userId,
    }).catch(() => null);
    if (!existing) {
      return res.status(404).json({
        error: {
          code: 'CONVERSATION_NOT_FOUND',
          message: 'Conversation not found',
        },
      });
    }
  }

  logger.info('Chat stream started', {
    organizationId,
    userId,
    questionLength: question.length,
    topK: parsedTopK,
    requestId: req.requestId,
    hasConversation: Boolean(conversationId),
  });

  // Set up SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Credentials': 'true',
  });

  // Create AbortController for upstream cancellation
  const abortController = new AbortController();

  // Listen for client disconnect - abort upstream generation
  const onClose = () => {
    if (!abortController.signal.aborted) {
      abortController.abort();
      logger.info('Client disconnected, aborting upstream LLM request', {
        organizationId,
        userId,
        requestId: req.requestId,
      });
    }
  };

  res.on('close', onClose);
  res.on('error', onClose);

  let streamCompleted = false;
  let clientGone = false;
  let ragResult = null;

  try {
    // Execute RAG pipeline with abort signal
    ragResult = await executeRAG({
      question,
      organizationId,
      topK: parsedTopK,
      signal: abortController.signal,
    });

    if (abortController.signal.aborted || isClientDisconnected(req)) {
      logger.info('Client disconnected before LLM response', {
        organizationId,
        requestId: req.requestId,
      });
      // Do NOT send done - client is gone, no completion event
      return;
    }

    if (ragResult.emptyEvidence) {
      // Insufficient evidence - return the response and complete.
      // Persist the exchange (user question + graceful response) on success.
      sendSSEEvent(res, 'token', { text: ragResult.response });
      sendSSEEvent(res, 'sources', { sources: [] });

      let persisted = false;
      let persistedConversationId = conversationId || null;
      let persistenceError = null;
      try {
        const result = await conversationService.persistTurn({
          conversationId: conversationId || null,
          organizationId,
          userId,
          question,
          answer: ragResult.response,
          sources: [],
          setAutoTitle: !conversationId,
        });
        persisted = result.persisted;
        persistedConversationId = result.conversationId;
      } catch (persistErr) {
        persistenceError = 'PERSISTENCE_FAILED';
        logger.error('Failed to persist empty-evidence chat turn', {
          organizationId,
          userId,
          requestId: req.requestId,
          error: persistErr.message,
        });
      }

      sendSSEEvent(res, 'done', {
        emptyEvidence: true,
        conversationId: persistedConversationId,
        persisted,
        ...(persistenceError ? { persistenceError } : {}),
      });
      streamCompleted = true;
      return;
    }

    // Send sources first so client can display them
    sendSSEEvent(res, 'sources', { sources: ragResult.sources });

    // Create citation sanitizer for incremental validation
    const sanitizer = new CitationSanitizer(ragResult.sources);

    // Stream LLM tokens with incremental citation validation
    let fullAnswer = '';
    for await (const chunk of ragResult.stream) {
      if (abortController.signal.aborted || isClientDisconnected(req)) {
        clientGone = true;
        logger.info('Client disconnected during streaming', {
          organizationId,
          requestId: req.requestId,
        });
        break;
      }

      const content = chunk.choices?.[0]?.delta?.content || '';
      if (content) {
        fullAnswer += content;
        // Incrementally sanitize citations
        const safeText = sanitizer.process(content);
        if (safeText) {
          sendSSEEvent(res, 'token', { text: safeText });
        }
      }

      // Check for finish reason
      if (chunk.choices?.[0]?.finish_reason) {
        break;
      }
    }

    // Flush any remaining buffered text (incomplete citations removed)
    const flushedText = sanitizer.flush();
    if (flushedText) {
      sendSSEEvent(res, 'token', { text: flushedText });
    }

    // Get the client-visible (sanitized) answer for persistence
    const sanitizedAnswer = sanitizer.getSanitizedAnswer();

    if (clientGone || abortController.signal.aborted) {
      logger.info('Request aborted before completion (client disconnect)', {
        organizationId,
        userId,
        requestId: req.requestId,
      });
      // Do NOT send done or persist an incomplete assistant response
      return;
    }

    streamCompleted = true;

    // Validate the ORIGINAL LLM output against sources for the done metadata.
    // The token stream above is already sanitized (invalid markers stripped),
    // but done reports the citation integrity of the raw generated answer so
    // clients can see when invalid citations were removed.
    const citationValidation = validateCitations(fullAnswer, ragResult.sources);

    if (!citationValidation.valid && ragResult.sources.length > 0) {
      logger.warn('Invalid citations found in answer (stripped from stream)', {
        organizationId,
        requestId: req.requestId,
        invalidCitations: citationValidation.invalidIds,
      });
    }

    // Persist the completed turn atomically (user + assistant + sources).
    // On failure, do not silently report success.
    let persisted = false;
    let persistedConversationId = conversationId || null;
    let persistenceError = null;
    try {
      const result = await conversationService.persistTurn({
        conversationId: conversationId || null,
        organizationId,
        userId,
        question,
        answer: sanitizedAnswer,
        sources: ragResult.sources,
        setAutoTitle: !conversationId,
      });
      persisted = result.persisted;
      persistedConversationId = result.conversationId;
    } catch (persistErr) {
      persistenceError = 'PERSISTENCE_FAILED';
      logger.error('Failed to persist chat turn', {
        organizationId,
        userId,
        requestId: req.requestId,
        conversationId: persistedConversationId,
        error: persistErr.message,
      });
    }

    // Send completion
    sendSSEEvent(res, 'done', {
      emptyEvidence: false,
      truncated: ragResult.truncated,
      conversationId: persistedConversationId,
      persisted,
      ...(persistenceError ? { persistenceError } : {}),
      citationValidation: {
        valid: citationValidation.valid,
        invalidCitations: citationValidation.invalidIds,
      },
    });
    streamCompleted = true;

  } catch (err) {
    // Handle abort/disconnect - no error event to client
    if (abortController.signal.aborted || isClientDisconnected(req)) {
      logger.info('Request aborted (client disconnect)', {
        organizationId,
        userId,
        requestId: req.requestId,
      });
      // Do NOT send done or error - client is gone
      return;
    }

    // Do not send done after error - prevents duplicate completion
    if (!streamCompleted) {
      const errorMessage = sanitizeErrorMessage(err);

      // Check if this is a provider error vs internal error
      if (err instanceof AppError) {
        sendSSEError(res, err.code || 'CHAT_ERROR', errorMessage);
      } else {
        sendSSEError(res, 'CHAT_ERROR', errorMessage);
      }
    }

    logger.error('Chat stream error', {
      organizationId,
      userId,
      requestId: req.requestId,
      error: err.message,
      stack: err.stack,
    });

    // Ensure we clean up the stream if possible
    if (ragResult?.stream && typeof ragResult.stream.return === 'function') {
      try {
        ragResult.stream.return();
      } catch (_cleanupErr) {
        // Ignore cleanup errors
      }
    }
  } finally {
    // Clean up event listeners (safely - mocks may not have off)
    if (typeof res.off === 'function') {
      res.off('close', onClose);
      res.off('error', onClose);
    }

    // Abort upstream if still active (cleanup)
    if (!abortController.signal.aborted) {
      abortController.abort();
    }

    // Response cleanup
    if (!res.writableEnded) {
      try {
        res.end();
      } catch (_endErr) {
        // Ignore end errors
      }
    }
  }
}

module.exports = {
  streamChatController,
  sendSSEEvent,
  sendSSEError,
};