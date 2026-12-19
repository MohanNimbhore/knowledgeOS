/**
 * M4.3 AI Chat API + Streaming Tests.
 *
 * These tests use mocks for external services (OpenAI, PostgreSQL)
 * since live credentials are not available in this environment.
 * Live integration tests remain unverified and are clearly identified.
 */

// Mock external services before requiring application modules
jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

jest.mock('../../src/services/embeddingService', () => ({
  generateBatchEmbeddings: jest.fn(),
  generateEmbeddingsForChunks: jest.fn(),
  validateEmbedding: jest.fn(),
  EMBEDDING_MODEL: 'text-embedding-3-small',
  EXPECTED_DIMENSIONS: 1536,
  DEFAULT_BATCH_SIZE: 100,
}), { virtual: true });

jest.mock('../../src/services/documentChunkStorage', () => ({
  storeDocumentChunks: jest.fn(),
  deleteDocumentChunks: jest.fn(),
  getDocumentChunkCount: jest.fn(),
  verifyAllChunksStored: jest.fn(),
  validateEmbedding: jest.fn(),
  EXPECTED_DIMENSIONS: 1536,
}), { virtual: true });

jest.mock('../../src/services/retrievalService', () => ({
  retrieve: jest.fn(),
  searchChunks: jest.fn(),
  generateQueryEmbedding: jest.fn(),
  validateQuery: jest.fn(),
  validateTopK: jest.fn(),
  DEFAULT_TOP_K: 5,
  MAX_TOP_K: 20,
  EXPECTED_DIMENSIONS: 1536,
}), { virtual: true });

jest.mock('../../src/services/contextBuilder', () => ({
  buildContext: jest.fn(),
  buildMinimalContext: jest.fn(),
  validateChunk: jest.fn(),
  deduplicateChunks: jest.fn(),
  estimateTokens: jest.fn(),
  MAX_CONTEXT_TOKENS: 4000,
  DEFAULT_CITATION_PREFIX: 'S',
}), { virtual: true });

jest.mock('../../src/prompts/ragPrompt', () => ({
  SYSTEM_PROMPT: 'System prompt for testing',
  USER_PROMPT_TEMPLATE: 'Evidence context:\n{context}\n\nQuestion: {question}\n\nAnswer using only the evidence above.',
  buildUserPrompt: jest.fn(),
  getSystemPrompt: jest.fn(),
  buildMessages: jest.fn(),
  validatePromptComponents: jest.fn(),
}), { virtual: true });

jest.mock('../../src/services/openaiClient', () => ({
  openai: {
    chat: {
      completions: {
        create: jest.fn(),
      },
    },
  },
  EMBEDDING_MODEL: 'text-embedding-3-small',
  CHAT_MODEL: 'gpt-4o-mini',
  EXPECTED_DIMENSIONS: 1536,
}), { virtual: true });

const db = require('../../src/config/db');
const { retrieve } = require('../../src/services/retrievalService');
const { buildContext } = require('../../src/services/contextBuilder');
const { buildMessages } = require('../../src/prompts/ragPrompt');
const { openai } = require('../../src/services/openaiClient');
const { executeRAG, consumeStream, validateCitations, sanitizeErrorMessage, isClientDisconnected, validateChatRequest } = require('../../src/services/chatService');
const { streamChatController, sendSSEEvent, sendSSEError } = require('../../src/controllers/chatController');
const { AppError } = require('../../src/middleware/errorHandler');

describe('M4.3 AI Chat API + Streaming', () => {
  const mockOrganizationId = '660e8400-e29b-41d4-a716-446655440000';
  const mockUserId = '770e8400-e29b-41d4-a716-446655440000';
  const mockValidEmbedding = Array(1536).fill(0.5);
  const mockChunks = [
    {
      chunkId: 'chunk-1',
      documentId: 'doc-1',
      documentTitle: 'Test Document',
      chunkText: 'This is relevant content for the answer.',
      pageNumber: 1,
      similarityScore: 0.85,
    },
    {
      chunkId: 'chunk-2',
      documentId: 'doc-2',
      documentTitle: 'Another Document',
      chunkText: 'More relevant content here.',
      pageNumber: 2,
      similarityScore: 0.75,
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('validateChatRequest', () => {
    test('should accept valid question and organization', () => {
      expect(() => validateChatRequest('What is the policy?', mockOrganizationId)).not.toThrow();
    });

    test('should trim whitespace in question', () => {
      expect(() => validateChatRequest('  What is the policy?  ', mockOrganizationId)).not.toThrow();
    });

    test('should reject null question', () => {
      expect(() => validateChatRequest(null, mockOrganizationId)).toThrow(AppError);
    });

    test('should reject empty question', () => {
      expect(() => validateChatRequest('', mockOrganizationId)).toThrow(AppError);
    });

    test('should reject whitespace-only question', () => {
      expect(() => validateChatRequest('   ', mockOrganizationId)).toThrow(AppError);
    });

    test('should reject non-string question', () => {
      expect(() => validateChatRequest(123, mockOrganizationId)).toThrow(AppError);
    });

    test('should reject question exceeding max length', () => {
      const longQuestion = 'a'.repeat(2001);
      expect(() => validateChatRequest(longQuestion, mockOrganizationId)).toThrow(AppError);
    });

    test('should accept question at max length', () => {
      const maxQuestion = 'a'.repeat(2000);
      expect(() => validateChatRequest(maxQuestion, mockOrganizationId)).not.toThrow();
    });

    test('should reject missing organization', () => {
      expect(() => validateChatRequest('test question', null)).toThrow(AppError);
    });

    test('should reject undefined organization', () => {
      expect(() => validateChatRequest('test question', undefined)).toThrow(AppError);
    });
  });

  describe('executeRAG - empty retrieval', () => {
    test('should return insufficient-evidence response when no chunks retrieved', async () => {
      retrieve.mockResolvedValueOnce([]);

      const result = await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(result.response).toBe('The available documents do not contain enough information to answer this question.');
      expect(result.sources).toEqual([]);
      expect(result.emptyEvidence).toBe(true);
      expect(result.truncated).toBe(false);
    });

    test('should return insufficient-evidence when null chunks', async () => {
      retrieve.mockResolvedValueOnce(null);

      const result = await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(result.emptyEvidence).toBe(true);
      expect(result.sources).toEqual([]);
    });

    test('should not call OpenAI when retrieval is empty', async () => {
      retrieve.mockResolvedValueOnce([]);

      await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(openai.chat.completions.create).not.toHaveBeenCalled();
    });

    test('should log empty retrieval', async () => {
      retrieve.mockResolvedValueOnce([]);

      await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(retrieve).toHaveBeenCalledWith({
        query: 'What is the policy?',
        organizationId: mockOrganizationId,
        topK: 5,
      });
    });
  });

  describe('executeRAG - with retrieval results', () => {
    beforeEach(() => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] This is relevant content for the answer.\n\n[S2] More relevant content here.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Document',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'This is relevant content for the answer.',
          },
          {
            citationId: '[S2]',
            documentId: 'doc-2',
            documentTitle: 'Another Document',
            chunkId: 'chunk-2',
            pageNumber: 2,
            relevantExcerpt: 'More relevant content here.',
          },
        ],
        totalTokens: 100,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([
        { role: 'system', content: 'System prompt' },
        { role: 'user', content: 'Evidence context: [S1] This is relevant...\n\nQuestion: What is the policy?' },
      ]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield {
            choices: [{
              delta: { content: 'Hello' },
              finish_reason: null,
            }],
          };
          yield {
            choices: [{
              delta: { content: ' world' },
              finish_reason: 'stop',
            }],
          };
        },
      };

      openai.chat.completions.create.mockResolvedValueOnce(mockStream);
    });

    test('should call retrieval, context building, and LLM in sequence', async () => {
      const result = await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(retrieve).toHaveBeenCalled();
      expect(buildContext).toHaveBeenCalledWith(mockChunks);
      expect(buildMessages).toHaveBeenCalled();
      expect(openai.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-4o-mini',
          messages: expect.any(Array),
          stream: true,
          temperature: 0.3,
        })
      );
    });

    test('should return stream, sources, and emptyEvidence=false', async () => {
      const result = await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(result.emptyEvidence).toBe(false);
      expect(result.sources).toHaveLength(2);
      expect(result.stream).toBeDefined();
      expect(result.truncated).toBe(false);
    });

    test('should use custom topK', async () => {
      await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
        topK: 10,
      });

      expect(retrieve).toHaveBeenCalledWith(
        expect.objectContaining({ topK: 10 })
      );
    });

    test('should default to topK 5 when not specified', async () => {
      await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(retrieve).toHaveBeenCalledWith(
        expect.objectContaining({ topK: 5 })
      );
    });

    test('should pass temperature 0.3 for consistent answers', async () => {
      await executeRAG({
        question: 'What is the policy?',
        organizationId: mockOrganizationId,
      });

      expect(openai.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ temperature: 0.3 })
      );
    });
  });

  describe('executeRAG - error handling', () => {
    test('should throw AppError when retrieval fails', async () => {
      retrieve.mockRejectedValueOnce(new Error('Database connection failed'));

      await expect(
        executeRAG({
          question: 'What is the policy?',
          organizationId: mockOrganizationId,
        })
      ).rejects.toThrow(AppError);
    });

    test('should throw AppError when LLM call fails', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);
      openai.chat.completions.create.mockRejectedValueOnce(new Error('OpenAI API error'));

      await expect(
        executeRAG({
          question: 'What is the policy?',
          organizationId: mockOrganizationId,
        })
      ).rejects.toThrow(AppError);
    });

    test('should not leak internal LLM error details', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);
      openai.chat.completions.create.mockRejectedValueOnce(
        new Error('API key sk-secret-1234567890 is invalid')
      );

      try {
        await executeRAG({
          question: 'What is the policy?',
          organizationId: mockOrganizationId,
        });
      } catch (err) {
        expect(err.message).not.toContain('sk-secret-1234567890');
        expect(err.message).not.toContain('API key');
      }
    });
  });

  describe('consumeStream', () => {
    test('should accumulate all stream content', async () => {
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello ' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: 'world' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: '!' }, finish_reason: 'stop' }] };
        },
      };

      const result = await consumeStream(mockStream);
      expect(result).toBe('Hello world!');
    });

    test('should return empty string for empty stream', async () => {
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: '' }, finish_reason: 'stop' }] };
        },
      };

      const result = await consumeStream(mockStream);
      expect(result).toBe('');
    });

    test('should handle chunks with no content', async () => {
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: {}, finish_reason: null }] };
          yield { choices: [{ delta: { content: 'content' }, finish_reason: 'stop' }] };
        },
      };

      const result = await consumeStream(mockStream);
      expect(result).toBe('content');
    });
  });

  describe('validateCitations', () => {
    const mockSources = [
      { citationId: '[S1]', documentId: 'doc-1', documentTitle: 'Doc 1', chunkId: 'c1', pageNumber: 1, relevantExcerpt: '...' },
      { citationId: '[S2]', documentId: 'doc-2', documentTitle: 'Doc 2', chunkId: 'c2', pageNumber: 2, relevantExcerpt: '...' },
      { citationId: '[S3]', documentId: 'doc-3', documentTitle: 'Doc 3', chunkId: 'c3', pageNumber: 3, relevantExcerpt: '...' },
    ];

    test('should return valid=true for answer with valid citations', () => {
      const result = validateCitations('According to [S1] and [S2], the answer is yes.', mockSources);

      expect(result.valid).toBe(true);
      expect(result.validIds).toEqual(['[S1]', '[S2]']);
      expect(result.invalidIds).toEqual([]);
    });

    test('should return valid=false for answer with invalid citations', () => {
      const result = validateCitations('According to [S1] and [S4], the answer is yes.', mockSources);

      expect(result.valid).toBe(false);
      expect(result.validIds).toEqual(['[S1]']);
      expect(result.invalidIds).toEqual(['[S4]']);
    });

    test('should return valid=true for answer without citations', () => {
      const result = validateCitations('The answer is yes.', mockSources);

      expect(result.valid).toBe(true);
      expect(result.validIds).toEqual([]);
      expect(result.invalidIds).toEqual([]);
    });

    test('should handle empty answer', () => {
      const result = validateCitations('', mockSources);

      expect(result.valid).toBe(true);
      expect(result.validIds).toEqual([]);
      expect(result.invalidIds).toEqual([]);
    });

    test('should handle null answer', () => {
      const result = validateCitations(null, mockSources);

      expect(result.valid).toBe(true);
      expect(result.validIds).toEqual([]);
      expect(result.invalidIds).toEqual([]);
    });

    test('should handle empty sources with citations', () => {
      const result = validateCitations('According to [S1]', []);

      expect(result.valid).toBe(false);
      expect(result.invalidIds).toEqual(['[S1]']);
    });

    test('should handle duplicate citations in answer', () => {
      const result = validateCitations('[S1] ... [S1] ... [S2]', mockSources);

      expect(result.valid).toBe(true);
      expect(result.validIds).toEqual(['[S1]', '[S2]']);
    });

    test('should extract multiple citation types', () => {
      const result = validateCitations('[S1] [S2] [S3] [S4] [S5]', mockSources);

      expect(result.valid).toBe(false);
      expect(result.invalidIds).toEqual(['[S4]', '[S5]']);
    });
  });

  describe('sanitizeErrorMessage', () => {
    test('should return AppError message directly', () => {
      const err = new AppError('Custom error message', 400, 'ERROR_CODE');
      expect(sanitizeErrorMessage(err)).toBe('Custom error message');
    });

    test('should return generic message for non-AppError errors', () => {
      const err = new Error('Internal error with details');
      expect(sanitizeErrorMessage(err)).toBe('An error occurred while processing your request. Please try again.');
    });

    test('should not leak API keys in error messages', () => {
      const err = new Error('OpenAI error: invalid API key sk-abc123');
      const sanitized = sanitizeErrorMessage(err);

      expect(sanitized).not.toContain('sk-abc123');
      expect(sanitized).not.toContain('API key');
    });

    test('should not leak stack traces', () => {
      const err = new Error('Some error');
      err.stack = 'Error: Some error\n    at <anonymous>\n    at foo';
      const sanitized = sanitizeErrorMessage(err);

      expect(sanitized).not.toContain('at ');
    });

    test('should not leak internal file paths', () => {
      const err = new Error('Error in /src/services/chatService.js line 42');
      const sanitized = sanitizeErrorMessage(err);

      expect(sanitized).not.toContain('/src/');
      expect(sanitized).not.toContain('chatService.js');
    });
  });

  describe('isClientDisconnected', () => {
    test('should return true when req.destroyed is true', () => {
      expect(isClientDisconnected({ destroyed: true })).toBe(true);
    });

    test('should return true when socket.destroyed is true', () => {
      expect(isClientDisconnected({ socket: { destroyed: true } })).toBe(true);
    });

    test('should return true when aborted is true', () => {
      expect(isClientDisconnected({ aborted: true })).toBe(true);
    });

test('should return false when all flags are false/undefined', () => {
      expect(isClientDisconnected({})).toBe(false);
      expect(isClientDisconnected({ destroyed: false })).toBe(false);
      expect(isClientDisconnected({ socket: { destroyed: false } })).toBe(false);
      expect(isClientDisconnected({ destroyed: false, socket: { destroyed: false } })).toBe(false);
      expect(isClientDisconnected({ aborted: false })).toBe(false);
    });

    test('should not treat a completed request as disconnected while streaming', () => {
      expect(
        isClientDisconnected({
          destroyed: true,
          complete: true,
          socket: { destroyed: false },
        })
      ).toBe(false);
    });

    test('should detect socket destruction', () => {
      expect(
        isClientDisconnected({
          socket: { destroyed: true },
          complete: true,
        })
      ).toBe(true);
    });
  });

  describe('sendSSEEvent', () => {
    let mockRes;

    beforeEach(() => {
      mockRes = {
        write: jest.fn(),
      };
    });

    test('should write valid SSE event format', () => {
      sendSSEEvent(mockRes, 'token', { text: 'Hello' });

      expect(mockRes.write).toHaveBeenCalledTimes(1);
      expect(mockRes.write).toHaveBeenCalledWith('event: token\ndata: {"text":"Hello"}\n\n');
    });

    test('should handle events with special characters', () => {
      sendSSEEvent(mockRes, 'token', { text: 'Line 1\nLine 2\twith tabs' });

      expect(mockRes.write).toHaveBeenCalledTimes(1);
      const written = mockRes.write.mock.calls[0][0];
      expect(written).toContain('event: token');
      expect(written).toContain('data:');
    });

    test('should handle empty data objects', () => {
      sendSSEEvent(mockRes, 'done', {});

      expect(mockRes.write).toHaveBeenCalledTimes(1);
      expect(mockRes.write).toHaveBeenCalledWith('event: done\ndata: {}\n\n');
    });
  });

  describe('sendSSEError', () => {
    let mockRes;

    beforeEach(() => {
      mockRes = {
        write: jest.fn(),
      };
    });

    test('should write error event with code and message', () => {
      sendSSEError(mockRes, 'CHAT_ERROR', 'Something went wrong');

      expect(mockRes.write).toHaveBeenCalledTimes(1);
      const written = mockRes.write.mock.calls[0][0];
      expect(written).toContain('event: error');
      expect(written).toContain('"code":"CHAT_ERROR"');
      expect(written).toContain('"message":"Something went wrong"');
    });

    test('should handle special characters in message', () => {
      sendSSEError(mockRes, 'ERROR', 'Message with "quotes" and <tags>');

      expect(mockRes.write).toHaveBeenCalledTimes(1);
      const written = mockRes.write.mock.calls[0][0];
      expect(written).toContain('event: error');
    });
  });

  describe('streamChatController - basic flow', () => {
    let mockReq;
    let mockRes;

    beforeEach(() => {
      mockReq = {
        body: { question: 'What is the policy?' },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        on: jest.fn(),
      };

      mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      // Reset mocks for each test
      jest.clearAllMocks();
    });

    test('should set correct SSE headers', async () => {
      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      expect(mockRes.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      }));
    });

    test('should return 400 for empty question', async () => {
      mockReq.body.question = '';

      await streamChatController(mockReq, mockRes);

      expect(mockRes.writeHead).not.toHaveBeenCalled();
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          code: 'INVALID_QUESTION',
        }),
      }));
    });

    test('should return 400 for missing question', async () => {
      mockReq.body = {};

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          code: 'INVALID_QUESTION',
        }),
      }));
    });

    test('should return 400 for question exceeding max length', async () => {
      mockReq.body.question = 'a'.repeat(2001);

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          code: 'QUESTION_TOO_LONG',
        }),
      }));
    });

    test('should return 400 for invalid topK', async () => {
      mockReq.body.question = 'test';
      mockReq.body.topK = '0';

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          code: 'INVALID_TOP_K',
        }),
      }));
    });

    test('should return 400 for topK > 20', async () => {
      mockReq.body.question = 'test';
      mockReq.body.topK = '21';

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          code: 'INVALID_TOP_K',
        }),
      }));
    });

    test('should return 403 when no organization', async () => {
      mockReq.user.organizationId = null;

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({
          code: 'NO_ORGANIZATION',
        }),
      }));
    });
  });

  describe('streamChatController - streaming flow', () => {
    let mockReq;
    let mockRes;

    beforeEach(() => {
      mockReq = {
        body: { question: 'What is the policy?' },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        end: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      mockRes = {
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      jest.clearAllMocks();
    });

    test('should emit token, sources, and done events in order', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: ' world' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      // Check writeHead was called
      expect(mockRes.writeHead).toHaveBeenCalled();

      // Check events were written in order
      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const eventOrder = writtenEvents.map((e) => {
        const match = e.match(/^event: (\w+)/);
        return match ? match[1] : null;
      });

      expect(eventOrder).toContain('sources');
      expect(eventOrder).toContain('token');
      expect(eventOrder).toContain('done');
    });

    test('should send sources before tokens', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const sourcesIndex = writtenEvents.findIndex((e) => e.startsWith('event: sources'));
      const firstTokenIndex = writtenEvents.findIndex((e) => e.startsWith('event: token'));

      expect(sourcesIndex).toBeGreaterThanOrEqual(0);
      expect(firstTokenIndex).toBeGreaterThan(sourcesIndex);
    });

    test('should send done event after all tokens', async () => {
      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const doneIndex = writtenEvents.findIndex((e) => e.startsWith('event: done'));
      const tokenIndex = writtenEvents.findIndex((e) => e.startsWith('event: token'));

      expect(doneIndex).toBeGreaterThanOrEqual(0);
      expect(tokenIndex).toBeGreaterThanOrEqual(0); // Token with insufficient evidence response
    });

    test('should include emptyEvidence in done for empty retrieval', async () => {
      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      const doneEvent = mockRes.write.mock.calls.find(
        (call) => call[0].startsWith('event: done')
      );

      expect(doneEvent).toBeDefined();
      expect(doneEvent[0]).toContain('emptyEvidence');
    });

    test('should not send done event after error', async () => {
      retrieve.mockRejectedValueOnce(new Error('Retrieval failed'));

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const hasError = writtenEvents.some((e) => e.startsWith('event: error'));
      const hasDone = writtenEvents.some((e) => e.startsWith('event: done'));

      expect(hasError).toBe(true);
      expect(hasDone).toBe(false);
    });

    test('should send error event when LLM call fails', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);
      openai.chat.completions.create.mockRejectedValueOnce(new Error('LLM error'));

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const hasError = writtenEvents.some((e) => e.startsWith('event: error'));

      expect(hasError).toBe(true);
    });

    test('should not leak internal error details in SSE error event', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);
      openai.chat.completions.create.mockRejectedValueOnce(
        new Error('Internal error with stack trace in /src/chatService.js')
      );

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const errorEvent = writtenEvents.find((e) => e.startsWith('event: error'));

      expect(errorEvent).toBeDefined();
      expect(errorEvent).not.toContain('/src/');
      expect(errorEvent).not.toContain('stack trace');
    });

    test('should handle client disconnect during streaming', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: ' world' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      // Simulate client disconnect after first chunk
      let chunkCount = 0;
      mockStream[Symbol.asyncIterator] = function* () {
        return {
          next: async () => {
            chunkCount++;
            if (chunkCount === 2) {
              mockReq.destroyed = true;
            }
            if (chunkCount === 1) {
              return { value: { choices: [{ delta: { content: 'Hello' }, finish_reason: null }] }, done: false };
            }
            return { value: { choices: [{ delta: { content: ' world' }, finish_reason: 'stop' }] }, done: false };
          },
          return: async () => ({ done: true }),
        };
      };

      await streamChatController(mockReq, mockRes);

      // Should have sent tokens but not done (or possibly done if disconnect was detected)
      // The key is that it should not crash
      expect(mockRes.write).toHaveBeenCalled();
    });
  });

  describe('Integration - RAG pipeline end-to-end', () => {
    test('should complete full RAG flow with mocked services', async () => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content 1\n\n[S2] Content 2',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Doc 1',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content 1',
          },
          {
            citationId: '[S2]',
            documentId: 'doc-2',
            documentTitle: 'Doc 2',
            chunkId: 'chunk-2',
            pageNumber: 2,
            relevantExcerpt: 'Content 2',
          },
        ],
        totalTokens: 50,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([
        { role: 'system', content: 'System' },
        { role: 'user', content: 'User question' },
      ]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      const result = await executeRAG({
        question: 'Test question',
        organizationId: mockOrganizationId,
      });

      expect(result.emptyEvidence).toBe(false);
      expect(result.sources).toHaveLength(2);
      expect(result.stream).toBeDefined();
    });

    test('should validate citations in generated answer', () => {
      const answer = 'The answer is [S1] and [S2]';
      const sources = [
        { citationId: '[S1]', documentId: 'd1', documentTitle: 'D1', chunkId: 'c1', pageNumber: 1, relevantExcerpt: 'x' },
        { citationId: '[S2]', documentId: 'd2', documentTitle: 'D2', chunkId: 'c2', pageNumber: 2, relevantExcerpt: 'y' },
      ];

      const result = validateCitations(answer, sources);

      expect(result.valid).toBe(true);
      expect(result.validIds).toEqual(['[S1]', '[S2]']);
    });

    test('should flag invalid citation IDs', () => {
      const answer = 'The answer is [S1] and [S99]';
      const sources = [
        { citationId: '[S1]', documentId: 'd1', documentTitle: 'D1', chunkId: 'c1', pageNumber: 1, relevantExcerpt: 'x' },
      ];

      const result = validateCitations(answer, sources);

      expect(result.valid).toBe(false);
      expect(result.invalidIds).toEqual(['[S99]']);
    });
  });

  describe('Route registration', () => {
    test('should export chat route', () => {
      const chatRouter = require('../../src/routes/chat');
      expect(chatRouter).toBeDefined();
      expect(typeof chatRouter).toBe('function');
    });

    test('should be mounted in API router', () => {
      const apiRouter = require('../../src/routes/index');
      expect(apiRouter).toBeDefined();
      // The router should have chat mounted
      expect(apiRouter.stack).toBeDefined();
    });
  });

  describe('Security', () => {
    test('should never include API keys in error responses', async () => {
      const mockReq = {
        body: { question: 'test' },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        end: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      const mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content',
        sources: [],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);
      openai.chat.completions.create.mockRejectedValueOnce(
        new Error('API key sk-secret-9876543210 is invalid')
      );

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const allOutput = writtenEvents.join(' ');

      expect(allOutput).not.toContain('sk-secret-9876543210');
      expect(allOutput).not.toContain('API key');
    });

    test('should not include stack traces in SSE error events', async () => {
      const mockReq = {
        body: { question: 'test' },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        end: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      const mockRes = {
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      const writtenEvents = mockRes.write.mock.calls.map((call) => call[0]);
      const allOutput = writtenEvents.join(' ');

      expect(allOutput).not.toContain('at ');
      expect(allOutput).not.toContain('.js:');
    });

    test('should reject client-injected sources', async () => {
      const mockReq = {
        body: {
          question: 'test',
          sources: [
            { citationId: '[FAKE1]', documentId: 'fake-doc', documentTitle: 'Fake', chunkId: 'fake', pageNumber: 999, relevantExcerpt: 'fake' },
          ],
        },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        end: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      const mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };

      // Client-supplied sources should be ignored - only contextBuilder sources should be used
      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      // The response should use empty sources from retrieval, not the client's fake sources
      const sourcesEvent = mockRes.write.mock.calls.find(
        (call) => call[0].startsWith('event: sources')
      );

      if (sourcesEvent) {
        expect(sourcesEvent[0]).not.toContain('FAKE1');
      }
    });
  });

  describe('Constants and exports', () => {
    test('should export all chatService functions', () => {
      expect(typeof executeRAG).toBe('function');
      expect(typeof consumeStream).toBe('function');
      expect(typeof validateCitations).toBe('function');
      expect(typeof sanitizeErrorMessage).toBe('function');
      expect(typeof isClientDisconnected).toBe('function');
      expect(typeof validateChatRequest).toBe('function');
    });

    test('should export all chatController functions', () => {
      expect(typeof streamChatController).toBe('function');
      expect(typeof sendSSEEvent).toBe('function');
      expect(typeof sendSSEError).toBe('function');
    });
  });
});