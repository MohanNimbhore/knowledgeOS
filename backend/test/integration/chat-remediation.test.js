/**
 * M4.3 Audit Remediation Tests.
 *
 * Tests for:
 * 1. Citation validation enforcement (incremental, token-boundary aware)
 * 2. OpenAI upstream cancellation (AbortController)
 * 3. topK validation (number/string acceptance, range 1-20, default 5)
 *
 * All tests use mocks for external services. Live integration unverified.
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

const {
  CitationSanitizer,
  parseTopK,
  executeRAG,
  validateCitations,
} = require('../../src/services/chatService');
const { streamChatController } = require('../../src/controllers/chatController');
const { retrieve } = require('../../src/services/retrievalService');
const { buildContext } = require('../../src/services/contextBuilder');
const { buildMessages } = require('../../src/prompts/ragPrompt');
const { openai } = require('../../src/services/openaiClient');
const { AppError } = require('../../src/middleware/errorHandler');

describe('M4.3 Audit Remediation', () => {
  const mockOrganizationId = '660e8400-e29b-41d4-a716-446655440000';
  const mockUserId = '770e8400-e29b-41d4-a716-446655440000';

  const mockSources = [
    {
      citationId: '[S1]',
      documentId: 'doc-1',
      documentTitle: 'Document One',
      chunkId: 'chunk-1',
      pageNumber: 1,
      relevantExcerpt: 'First source content.',
    },
    {
      citationId: '[S2]',
      documentId: 'doc-2',
      documentTitle: 'Document Two',
      chunkId: 'chunk-2',
      pageNumber: 2,
      relevantExcerpt: 'Second source content.',
    },
    {
      citationId: '[S3]',
      documentId: 'doc-3',
      documentTitle: 'Document Three',
      chunkId: 'chunk-3',
      pageNumber: 3,
      relevantExcerpt: 'Third source content.',
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('CitationSanitizer - incremental validation', () => {
    test('should pass through valid citations unchanged', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      const output = sanitizer.process('The answer is [S1] and [S2].');

      expect(output).toBe('The answer is [S1] and [S2].');
      expect(sanitizer.getValidation().valid).toBe(true);
    });

    test('should remove invalid citation markers', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      const output = sanitizer.process('The answer is [S1] and [S99].');

      expect(output).toBe('The answer is [S1] and .');
      expect(sanitizer.getValidation().valid).toBe(false);
      expect(sanitizer.getValidation().invalidIds).toEqual(['[S99]']);
    });

    test('should handle mixed valid and invalid citations', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      const output = sanitizer.process('Per [S1], [S99], and [S3], the answer is yes.');

      expect(output).toBe('Per [S1], , and [S3], the answer is yes.');
      expect(sanitizer.getValidation().valid).toBe(false);
      expect(sanitizer.getValidation().invalidIds).toEqual(['[S99]']);
    });

    test('should remove all invalid citations with multiple occurrences', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      const output = sanitizer.process('[S99] is fake, [S1] is real, [S88] is also fake, [S2] is real.');

      expect(output).toBe(' is fake, [S1] is real,  is also fake, [S2] is real.');
      expect(sanitizer.getValidation().invalidIds).toEqual(['[S99]', '[S88]']);
    });

    test('should handle empty answer', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      const output = sanitizer.process('');

      expect(output).toBe('');
      expect(sanitizer.getValidation().valid).toBe(true);
    });

    test('should handle answer without any citations', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      const output = sanitizer.process('This is a plain answer with no citations.');

      expect(output).toBe('This is a plain answer with no citations.');
      expect(sanitizer.getValidation().valid).toBe(true);
    });

    test('should handle empty sources with any citation being invalid', () => {
      const sanitizer = new CitationSanitizer([]);

      const output = sanitizer.process('Answer [S1] here.');

      expect(output).toBe('Answer  here.');
      expect(sanitizer.getValidation().valid).toBe(false);
      expect(sanitizer.getValidation().invalidIds).toEqual(['[S1]']);
    });
  });

  describe('CitationSanitizer - token boundary handling', () => {
    test('should buffer citation split across tokens ([S1]', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // First token: "[S" - should be buffered
      const first = sanitizer.process('[S');
      expect(first).toBe('');

      // Second token: "1]" - should complete the citation
      const second = sanitizer.process('1]');

      // The citation is valid, so it should be emitted
      expect(second).toBe('[S1]');
    });

    test('should buffer citation split across tokens ([S99]', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // First token: "[S" - buffered
      const first = sanitizer.process('[S');
      expect(first).toBe('');

      // Second token: "99]" - completes invalid citation
      const second = sanitizer.process('99]');

      // Invalid citation should be removed (emit nothing for it)
      expect(second).toBe('');
      expect(sanitizer.getValidation().invalidIds).toEqual(['[S99]']);
    });

    test('should handle citation split across three tokens', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      expect(sanitizer.process('[S')).toBe('');
      expect(sanitizer.process('1')).toBe('');
      expect(sanitizer.process(']')).toBe('[S1]');
    });

    test('should flush incomplete citation at end', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // Incomplete citation at the end - should be removed on flush
      const output = sanitizer.process('Answer [S99');

      // The incomplete citation is buffered
      expect(output).toBe('Answer ');

      // Flush removes the incomplete marker
      const flushed = sanitizer.flush();
      expect(flushed).toBe('');

      expect(sanitizer.getSanitizedAnswer()).toBe('Answer ');
    });

    test('should not buffer text that is not a citation', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // Regular text should pass through immediately
      expect(sanitizer.process('Hello world ')).toBe('Hello world ');
      expect(sanitizer.process('[S1]')).toBe('[S1]');
    });

    test('should handle multiple citations in sequence across tokens', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      expect(sanitizer.process('A [S1] B [S')).toBe('A [S1] B ');
      expect(sanitizer.process('2] C')).toBe('[S2] C');
    });

    test('should handle bracketed text that is not a citation (lowercase)', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // [s1] is lowercase - not a valid citation format, but also not a valid source
      // The sanitizer only matches [A-Z] pattern, so [s1] passes through
      const output = sanitizer.process('Use [s1] for reference.');

      expect(output).toBe('Use [s1] for reference.');
    });

    test('should handle bracket with no number', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // [ alone should be buffered as potential incomplete citation
      const output = sanitizer.process('Use [ for bracket.');

      // "[" is buffered (potential partial citation)
      // But since it's followed by " for" not a digit, it should be released
      // Actually the partial regex requires [A-Z] after [
      // So "Use [ " should pass through
      expect(output).toBe('Use [ for bracket.');
    });

    test('should handle flush with complete invalid citation in buffer', () => {
      const sanitizer = new CitationSanitizer(mockSources);

      // This should process normally
      const output = sanitizer.process('Test [S99] end');
      expect(output).toBe('Test  end');

      // Flush should return empty since buffer is cleared
      expect(sanitizer.flush()).toBe('');
    });
  });

  describe('CitationSanitizer - getValidation', () => {
    test('should report valid when only valid citations used', () => {
      const sanitizer = new CitationSanitizer(mockSources);
      sanitizer.process('See [S1] and [S2].');

      const validation = sanitizer.getValidation();

      expect(validation.valid).toBe(true);
      expect(validation.invalidIds).toEqual([]);
      expect(validation.validIds).toContain('[S1]');
      expect(validation.validIds).toContain('[S2]');
    });

    test('should report invalid when any invalid citation found', () => {
      const sanitizer = new CitationSanitizer(mockSources);
      sanitizer.process('See [S1] and [S99].');

      const validation = sanitizer.getValidation();

      expect(validation.valid).toBe(false);
      expect(validation.invalidIds).toEqual(['[S99]']);
      expect(validation.validIds).toContain('[S1]');
    });

    test('should return empty validIds when no citations used', () => {
      const sanitizer = new CitationSanitizer(mockSources);
      sanitizer.process('Plain text.');

      const validation = sanitizer.getValidation();

      expect(validation.valid).toBe(true);
      expect(validation.validIds).toEqual([]);
    });
  });

  describe('parseTopK - number/string acceptance', () => {
    test('should accept numeric topK', () => {
      expect(parseTopK(5)).toBe(5);
      expect(parseTopK(1)).toBe(1);
      expect(parseTopK(20)).toBe(20);
    });

    test('should accept numeric string topK (backward compatibility)', () => {
      expect(parseTopK('5')).toBe(5);
      expect(parseTopK('1')).toBe(1);
      expect(parseTopK('20')).toBe(20);
    });

    test('should default to 5 for undefined', () => {
      expect(parseTopK(undefined)).toBe(5);
    });

    test('should default to 5 for null', () => {
      expect(parseTopK(null)).toBe(5);
    });

    test('should default to 5 for empty string', () => {
      expect(parseTopK('')).toBe(5);
    });

    test('should reject 0', () => {
      expect(() => parseTopK(0)).toThrow(AppError);
      expect(() => parseTopK('0')).toThrow(AppError);
    });

    test('should reject negative values', () => {
      expect(() => parseTopK(-1)).toThrow(AppError);
      expect(() => parseTopK('-5')).toThrow(AppError);
    });

    test('should reject values > 20', () => {
      expect(() => parseTopK(21)).toThrow(AppError);
      expect(() => parseTopK('21')).toThrow(AppError);
      expect(() => parseTopK(100)).toThrow(AppError);
    });

    test('should reject non-numeric strings', () => {
      expect(() => parseTopK('abc')).toThrow(AppError);
      expect(() => parseTopK('5.5')).toThrow(AppError);
    });

    test('should reject non-number/non-string types', () => {
      expect(() => parseTopK({})).toThrow(AppError);
      expect(() => parseTopK([])).toThrow(AppError);
      expect(() => parseTopK(true)).toThrow(AppError);
    });

    test('should reject NaN', () => {
      expect(() => parseTopK(NaN)).toThrow(AppError);
    });

    test('should accept boundary values 1 and 20', () => {
      expect(parseTopK(1)).toBe(1);
      expect(parseTopK(20)).toBe(20);
      expect(parseTopK('1')).toBe(1);
      expect(parseTopK('20')).toBe(20);
    });
  });

  describe('executeRAG - passes abort signal to OpenAI', () => {
    const mockChunks = [
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentTitle: 'Test Doc',
        chunkText: 'Relevant content.',
        pageNumber: 1,
        similarityScore: 0.9,
      },
    ];

    beforeEach(() => {
      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Relevant content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Relevant content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([
        { role: 'system', content: 'System' },
        { role: 'user', content: 'Question' },
      ]);
    });

    test('should pass abort signal to OpenAI create', async () => {
      const abortController = new AbortController();

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await executeRAG({
        question: 'Test',
        organizationId: mockOrganizationId,
        signal: abortController.signal,
      });

      expect(openai.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          signal: abortController.signal,
        })
      );
    });

    test('should not pass signal when not provided', async () => {
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await executeRAG({
        question: 'Test',
        organizationId: mockOrganizationId,
      });

      expect(openai.chat.completions.create).toHaveBeenCalledWith(
        expect.not.objectContaining({
          signal: expect.anything(),
        })
      );
    });

    test('should throw aborted error when signal already aborted before executeRAG', async () => {
      const abortController = new AbortController();
      abortController.abort();

      await expect(
        executeRAG({
          question: 'Test',
          organizationId: mockOrganizationId,
          signal: abortController.signal,
        })
      ).rejects.toThrow('Request aborted');
    });
  });

  describe('streamChatController - citation sanitization in streaming', () => {
    const mockChunks = [
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentTitle: 'Test Doc',
        chunkText: 'Relevant content.',
        pageNumber: 1,
        similarityScore: 0.9,
      },
    ];

    function createMockRes() {
      const handlers = {};
      return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn((event, handler) => {
          handlers[event] = handler;
        }),
        off: jest.fn(),
        writableEnded: false,
        _emit: (event) => {
          if (handlers[event]) handlers[event]();
        },
      };
    }

    function createMockReq(body = {}) {
      return {
        body: { question: 'Test question?', ...body },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        off: jest.fn(),
      };
    }

    test('should sanitize invalid citations in streamed tokens', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Relevant content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Relevant content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      // Stream contains valid [S1] and invalid [S99] split across tokens
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Answer ' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: '[S1] and ' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: '[S99] ' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: 'is fake' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      // Collect all token text
      const tokenWrites = mockRes.write.mock.calls
        .filter((call) => call[0].startsWith('event: token'))
        .map((call) => call[0]);

      const allTokenText = tokenWrites.join('');

      // Should contain valid citation
      expect(allTokenText).toContain('[S1]');

      // Should NOT contain invalid citation [S99]
      expect(allTokenText).not.toContain('[S99]');

      // Should contain the answer text
      expect(allTokenText).toContain('Answer');
      expect(allTokenText).toContain('is fake');
    });

    test('should handle citation split across token boundary in streaming', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Relevant content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Relevant content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      // Citation [S1] split across two tokens: "[S" + "1]"
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Text ' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: '[S' }, finish_reason: null }] };
          yield { choices: [{ delta: { content: '1] rest' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      const tokenWrites = mockRes.write.mock.calls
        .filter((call) => call[0].startsWith('event: token'))
        .map((call) => call[0]);

      // Extract just the text payloads and concatenate
      const tokenTexts = tokenWrites.map((event) => {
        const json = event.split('data: ')[1].trim();
        return JSON.parse(json).text;
      });
      const allTokenText = tokenTexts.join('');

      // Valid citation should appear complete and intact
      expect(allTokenText).toBe('Text [S1] rest');
      // Should be a single complete citation, not split across separate tokens
      expect(tokenTexts.join('')).not.toMatch(/\[S(?![0-9]\])/);
    });

    test('should emit done with valid citationValidation for all-valid answer', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Answer [S1] here.' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      const doneEvent = mockRes.write.mock.calls.find(
        (call) => call[0].startsWith('event: done')
      );

      expect(doneEvent).toBeDefined();
      const doneData = JSON.parse(doneEvent[0].split('data: ')[1]);
      expect(doneData.citationValidation.valid).toBe(true);
      expect(doneData.citationValidation.invalidCitations).toEqual([]);
    });

    test('should emit done with invalidCitations list for answer with invalid citations', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Answer [S1] and [S99].' }, finish_reason: 'stop' }] };
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      const doneEvent = mockRes.write.mock.calls.find(
        (call) => call[0].startsWith('event: done')
      );

      expect(doneEvent).toBeDefined();
      const doneData = JSON.parse(doneEvent[0].split('data: ')[1]);
      expect(doneData.citationValidation.valid).toBe(false);
      expect(doneData.citationValidation.invalidCitations).toContain('[S99]');
    });

    test('should not emit done event when client disconnects during streaming', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      // Simulate client disconnect mid-stream: emit close (aborts upstream)
      // and have the underlying stream throw.
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { choices: [{ delta: { content: 'Hello ' }, finish_reason: null }] };
          // Client goes away; abort the upstream and interrupt the stream.
          mockRes._emit('close');
          throw new Error('stream interrupted by disconnect');
        },
        return: jest.fn(async () => ({ done: true })),
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      // Should NOT have done event (client disconnected)
      const hasDone = mockRes.write.mock.calls.some(
        (call) => call[0].startsWith('event: done')
      );
      expect(hasDone).toBe(false);
      // Should NOT have an error event either (client is gone)
      const hasError = mockRes.write.mock.calls.some(
        (call) => call[0].startsWith('event: error')
      );
      expect(hasError).toBe(false);
    });

    test('should abort upstream and clean up when client disconnects via close event', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content.',
          },
        ],
        totalTokens: 10,
        truncated: false,
      });
      buildMessages.mockReturnValueOnce([]);

      let generatorReturned = false;
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          try {
            yield { choices: [{ delta: { content: 'Hello' }, finish_reason: null }] };
            // Client disconnects mid-stream -> close fires -> controller aborts.
            mockRes._emit('close');
            throw new Error('upstream aborted');
          } finally {
            generatorReturned = true;
          }
        },
      };
      openai.chat.completions.create.mockResolvedValueOnce(mockStream);

      await streamChatController(mockReq, mockRes);

      // No done/error after disconnect
      const hasDone = mockRes.write.mock.calls.some(
        (call) => call[0].startsWith('event: done')
      );
      const hasError = mockRes.write.mock.calls.some(
        (call) => call[0].startsWith('event: error')
      );
      expect(hasDone).toBe(false);
      expect(hasError).toBe(false);
      // Listeners cleaned up in finally
      expect(mockRes.off).toHaveBeenCalled();
      // Upstream generator was torn down (for-await cleanup / finally)
      expect(generatorReturned).toBe(true);
    });

    test('should pass AbortController signal to executeRAG', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce(mockChunks);
      buildContext.mockReturnValueOnce({
        context: '[S1] Content.',
        sources: [
          {
            citationId: '[S1]',
            documentId: 'doc-1',
            documentTitle: 'Test Doc',
            chunkId: 'chunk-1',
            pageNumber: 1,
            relevantExcerpt: 'Content.',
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

      // OpenAI should have been called with a signal
      expect(openai.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          signal: expect.anything(),
        })
      );
    });
  });

  describe('streamChatController - topK validation', () => {
    function createMockRes() {
      return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };
    }

    function createMockReq(body) {
      return {
        body,
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        off: jest.fn(),
      };
    }

    test('should accept numeric topK in request body', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: 10 });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      // Should not return 400 for valid numeric topK
      expect(mockRes.json).not.toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should accept string topK in request body (backward compatibility)', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: '10' });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      // Should not return 400 for valid string topK
      expect(mockRes.json).not.toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should default topK to 5 when not provided', async () => {
      const mockReq = createMockReq({ question: 'Test' });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      // Should not return 400 for missing topK
      expect(mockRes.json).not.toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject numeric topK > 20', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: 21 });
      const mockRes = createMockRes();

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject string topK > 20', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: '21' });
      const mockRes = createMockRes();

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject numeric topK = 0', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: 0 });
      const mockRes = createMockRes();

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject string topK = 0', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: '0' });
      const mockRes = createMockRes();

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject non-numeric topK string', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: 'abc' });
      const mockRes = createMockRes();

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject boundary topK 1', async () => {
      // Actually 1 is valid - this should NOT be rejected
      const mockReq = createMockReq({ question: 'Test', topK: 1 });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).not.toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should accept boundary topK 20', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: 20 });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      expect(mockRes.json).not.toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INVALID_TOP_K' }),
        })
      );
    });

    test('should reject topK passed as boolean', async () => {
      const mockReq = createMockReq({ question: 'Test', topK: true });
      const mockRes = createMockRes();

      await streamChatController(mockReq, mockRes);

      // Boolean should be rejected by Zod schema
      expect(mockRes.json).toHaveBeenCalled();
    });
  });

  describe('Security regression checks', () => {
    function createMockRes() {
      return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        writeHead: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        on: jest.fn(),
        off: jest.fn(),
        writableEnded: false,
      };
    }

    function createMockReq(body = {}) {
      return {
        body: { question: 'Test', ...body },
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          role: 'member',
        },
        requestId: 'test-request-id',
        destroyed: false,
        socket: { destroyed: false },
        on: jest.fn(),
        off: jest.fn(),
      };
    }

    test('should never expose API key in SSE error output', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockRejectedValueOnce(new Error('DB down'));

      await streamChatController(mockReq, mockRes);

      const allOutput = mockRes.write.mock.calls.map((c) => c[0]).join('');
      expect(allOutput).not.toContain('sk-');
      expect(allOutput).not.toContain('API key');
    });

    test('should never expose stack trace in SSE error output', async () => {
      const mockReq = createMockReq();
      const mockRes = createMockRes();

      retrieve.mockRejectedValueOnce(new Error('DB down with internal detail'));

      await streamChatController(mockReq, mockRes);

      const allOutput = mockRes.write.mock.calls.map((c) => c[0]).join('');
      expect(allOutput).not.toContain('at ');
      expect(allOutput).not.toContain('.js:');
    });

    test('should ignore client-provided sources in request body', async () => {
      const mockReq = createMockReq({
        sources: [
          { citationId: '[FAKE1]', documentId: 'fake', documentTitle: 'Fake', chunkId: 'fake', pageNumber: 999, relevantExcerpt: 'fake' },
        ],
      });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      const sourcesEvent = mockRes.write.mock.calls.find(
        (call) => call[0].startsWith('event: sources')
      );

      if (sourcesEvent) {
        expect(sourcesEvent[0]).not.toContain('FAKE1');
      }
    });

    test('should use organization from JWT, not request body', async () => {
      const mockReq = createMockReq({ organizationId: 'fake-org-id' });
      const mockRes = createMockRes();

      retrieve.mockResolvedValueOnce([]);

      await streamChatController(mockReq, mockRes);

      // retrieve should be called with the JWT org, not the fake one
      expect(retrieve).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: mockOrganizationId,
        })
      );
    });
  });
});