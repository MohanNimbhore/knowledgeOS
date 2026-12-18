/**
 * Unit Tests for M4.2 Context Builder Service.
 *
 * These tests use mocks and verify the context building logic.
 * No external dependencies required.
 */

const {
  buildContext,
  buildMinimalContext,
  validateChunk,
  deduplicateChunks,
  estimateTokens,
  MAX_CONTEXT_TOKENS,
  DEFAULT_CITATION_PREFIX,
} = require('../../src/services/contextBuilder');
const { AppError } = require('../../src/middleware/errorHandler');

const createMockChunk = (overrides = {}) => {
  const id = overrides.id ?? 1;
  const docId = overrides.docId ?? 1;
  return {
    chunkId: `chunk-${id}`,
    documentId: `doc-${docId}`,
    documentTitle: overrides.title ?? 'Test Document',
    chunkText: overrides.text ?? 'This is a test chunk content.',
    pageNumber: overrides.pageNumber ?? 1,
    ...overrides,
  };
};

describe('M4.2 Context Builder Service', () => {
  describe('validateChunk', () => {
    test('should accept valid chunk', () => {
      const chunk = createMockChunk();
      expect(() => validateChunk(chunk, 0)).not.toThrow();
    });

    test('should reject null chunk', () => {
      expect(() => validateChunk(null, 0)).toThrow(AppError);
    });

    test('should reject non-object chunk', () => {
      expect(() => validateChunk('string', 0)).toThrow(AppError);
    });

    test('should reject missing chunkId', () => {
      const chunk = createMockChunk({ chunkId: undefined });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject missing documentId', () => {
      const chunk = createMockChunk({ documentId: undefined });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject missing documentTitle', () => {
      const chunk = createMockChunk({ documentTitle: undefined });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject missing chunkText', () => {
      const chunk = createMockChunk({ chunkText: undefined });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject empty chunkText', () => {
      const chunk = createMockChunk({ chunkText: '' });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject whitespace-only chunkText', () => {
      const chunk = createMockChunk({ chunkText: '   ' });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject non-string chunkText', () => {
      const chunk = createMockChunk({ chunkText: 123 });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should accept valid pageNumber', () => {
      const chunk = createMockChunk({ pageNumber: 5 });
      expect(() => validateChunk(chunk, 0)).not.toThrow();
    });

    test('should accept null pageNumber', () => {
      const chunk = createMockChunk({ pageNumber: null });
      expect(() => validateChunk(chunk, 0)).not.toThrow();
    });

    test('should accept undefined pageNumber', () => {
      const chunk = createMockChunk({ pageNumber: undefined });
      expect(() => validateChunk(chunk, 0)).not.toThrow();
    });

    test('should reject non-integer pageNumber', () => {
      const chunk = createMockChunk({ pageNumber: 1.5 });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should reject non-number pageNumber', () => {
      const chunk = createMockChunk({ pageNumber: '1' });
      expect(() => validateChunk(chunk, 0)).toThrow(AppError);
    });

    test('should include index in error message', () => {
      const chunk = createMockChunk({ chunkText: '' });
      try {
        validateChunk(chunk, 5);
      } catch (err) {
        expect(err.message).toContain('index 5');
      }
    });
  });

  describe('deduplicateChunks', () => {
    test('should return empty array for empty input', () => {
      expect(deduplicateChunks([])).toEqual([]);
    });

    test('should return single chunk unchanged', () => {
      const chunk = createMockChunk();
      expect(deduplicateChunks([chunk])).toEqual([chunk]);
    });

    test('should remove duplicate chunkIds keeping first occurrence', () => {
      const chunk1 = createMockChunk({ id: 1, text: 'First' });
      const chunk2 = createMockChunk({ id: 1, text: 'Second' });
      const chunk3 = createMockChunk({ id: 2, text: 'Third' });

      const result = deduplicateChunks([chunk1, chunk2, chunk3]);

      expect(result).toHaveLength(2);
      expect(result[0].chunkText).toBe('First');
      expect(result[1].chunkText).toBe('Third');
    });

    test('should preserve order of first occurrences', () => {
      const chunkA = createMockChunk({ id: 'a', text: 'A' });
      const chunkB = createMockChunk({ id: 'b', text: 'B' });
      const chunkAdup = createMockChunk({ id: 'a', text: 'A-dup' });

      const result = deduplicateChunks([chunkA, chunkB, chunkAdup]);

      expect(result).toHaveLength(2);
      expect(result[0].chunkId).toBe('chunk-a');
      expect(result[1].chunkId).toBe('chunk-b');
    });
  });

  describe('estimateTokens', () => {
    test('should estimate tokens for empty string', () => {
      expect(estimateTokens('')).toBe(0);
    });

    test('should estimate tokens roughly 1 per 4 chars', () => {
      expect(estimateTokens('abcd')).toBe(1);
      expect(estimateTokens('abcdefgh')).toBe(2);
      expect(estimateTokens('a'.repeat(100))).toBe(25);
    });

    test('should round up', () => {
      expect(estimateTokens('abc')).toBe(1);
      expect(estimateTokens('abcde')).toBe(2);
    });
  });

  describe('buildContext', () => {
    test('should return empty context for empty chunks', () => {
      const result = buildContext([]);

      expect(result.context).toBe('');
      expect(result.sources).toEqual([]);
      expect(result.totalTokens).toBe(0);
      expect(result.truncated).toBe(false);
    });

    test('should return empty context for null/undefined chunks', () => {
      const result = buildContext(null);

      expect(result.context).toBe('');
      expect(result.sources).toEqual([]);
    });

    test('should build context with single chunk', () => {
      const chunk = createMockChunk({ id: 1, text: 'Policy states X.' });

      const result = buildContext([chunk]);

      expect(result.sources).toHaveLength(1);
      expect(result.sources[0].citationId).toBe('[S1]');
      expect(result.context).toContain('[S1]');
      expect(result.context).toContain('Policy states X.');
      expect(result.totalTokens).toBeGreaterThan(0);
      expect(result.truncated).toBe(false);
    });

    test('should build context with multiple chunks', () => {
      const chunks = [
        createMockChunk({ id: 1, text: 'First chunk content.' }),
        createMockChunk({ id: 2, text: 'Second chunk content.' }),
        createMockChunk({ id: 3, text: 'Third chunk content.' }),
      ];

      const result = buildContext(chunks);

      expect(result.sources).toHaveLength(3);
      expect(result.sources[0].citationId).toBe('[S1]');
      expect(result.sources[1].citationId).toBe('[S2]');
      expect(result.sources[2].citationId).toBe('[S3]');
      expect(result.context).toContain('[S1]');
      expect(result.context).toContain('[S2]');
      expect(result.context).toContain('[S3]');
    });

    test('should assign correct citation IDs sequentially', () => {
      const chunks = Array(5).fill(null).map((_, i) => createMockChunk({ id: i + 1 }));

      const result = buildContext(chunks);

      for (let i = 0; i < 5; i++) {
        expect(result.sources[i].citationId).toBe(`[S${i + 1}]`);
      }
    });

    test('should preserve document metadata in sources', () => {
      const chunk = createMockChunk({
        id: 'abc',
        docId: 'xyz',
        title: 'My Document',
        pageNumber: 42,
      });

      const result = buildContext([chunk]);

      expect(result.sources[0]).toEqual({
        citationId: '[S1]',
        documentId: 'doc-xyz',
        documentTitle: 'My Document',
        chunkId: 'chunk-abc',
        pageNumber: 42,
        relevantExcerpt: chunk.chunkText.trim(),
      });
    });

    test('should handle missing pageNumber as null', () => {
      const chunk = createMockChunk({ pageNumber: undefined });

      const result = buildContext([chunk]);

      expect(result.sources[0].pageNumber).toBeNull();
    });

    test('should handle null pageNumber', () => {
      const chunk = createMockChunk({ pageNumber: null });

      const result = buildContext([chunk]);

      expect(result.sources[0].pageNumber).toBeNull();
    });

    test('should remove duplicate chunks', () => {
      const chunks = [
        createMockChunk({ id: 1, text: 'First' }),
        createMockChunk({ id: 1, text: 'Duplicate' }),
        createMockChunk({ id: 2, text: 'Second' }),
      ];

      const result = buildContext(chunks);

      expect(result.sources).toHaveLength(2);
      expect(result.sources[0].citationId).toBe('[S1]');
      expect(result.sources[1].citationId).toBe('[S2]');
      expect(result.sources[0].relevantExcerpt).toBe('First');
    });

    test('should truncate when context exceeds maxTokens', () => {
      const largeText = 'A'.repeat(2000); // ~500 tokens each
      const chunks = [
        createMockChunk({ id: 1, text: largeText }),
        createMockChunk({ id: 2, text: largeText }),
        createMockChunk({ id: 3, text: largeText }),
      ];

      const result = buildContext(chunks, { maxTokens: 800 });

      expect(result.truncated).toBe(true);
      expect(result.sources.length).toBeLessThan(3);
      expect(result.totalTokens).toBeLessThanOrEqual(800);
    });

    test('should respect custom maxTokens option', () => {
      const text = 'B'.repeat(400); // ~100 tokens
      const chunks = [
        createMockChunk({ id: 1, text }),
        createMockChunk({ id: 2, text }),
      ];

      const result = buildContext(chunks, { maxTokens: 150 });

      expect(result.truncated).toBe(true);
      expect(result.sources.length).toBe(1);
    });

    test('should respect custom citationPrefix option', () => {
      const chunks = [createMockChunk({ id: 1 }), createMockChunk({ id: 2 })];

      const result = buildContext(chunks, { citationPrefix: 'DOC' });

      expect(result.sources[0].citationId).toBe('[DOC1]');
      expect(result.sources[1].citationId).toBe('[DOC2]');
      expect(result.context).toContain('[DOC1]');
      expect(result.context).toContain('[DOC2]');
    });

    test('should use DEFAULT_CITATION_PREFIX when not specified', () => {
      const chunks = [createMockChunk()];

      const result = buildContext(chunks);

      expect(result.sources[0].citationId).toBe(`[${DEFAULT_CITATION_PREFIX}1]`);
    });

    test('should throw on invalid chunk structure', () => {
      const chunks = [
        createMockChunk(),
        { invalid: 'structure' },
      ];

      expect(() => buildContext(chunks)).toThrow(AppError);
    });

    test('should not invent page numbers', () => {
      const chunk = createMockChunk({ pageNumber: undefined });

      const result = buildContext([chunk]);

      expect(result.sources[0].pageNumber).toBeNull();
      expect(result.sources[0]).not.toHaveProperty('pageNumber', 1);
    });

    test('should not invent document metadata', () => {
      const chunk = createMockChunk();

      const result = buildContext([chunk]);

      expect(result.sources[0].documentId).toBe(chunk.documentId);
      expect(result.sources[0].documentTitle).toBe(chunk.documentTitle);
      expect(result.sources[0].chunkId).toBe(chunk.chunkId);
    });

    test('should handle chunks with special characters in text', () => {
      const chunk = createMockChunk({
        text: 'Special chars: \n\t"\\\' & < > [S1] { }',
      });

      const result = buildContext([chunk]);

      expect(result.context).toContain('Special chars:');
      expect(result.sources[0].relevantExcerpt).toContain('Special chars:');
    });

    test('should separate context entries with double newline', () => {
      const chunks = [
        createMockChunk({ id: 1, text: 'First' }),
        createMockChunk({ id: 2, text: 'Second' }),
      ];

      const result = buildContext(chunks);

      expect(result.context).toBe('[S1] First\n\n[S2] Second');
    });
  });

  describe('buildMinimalContext', () => {
    test('should return empty for empty chunks', () => {
      const result = buildMinimalContext([]);

      expect(result.context).toBe('');
      expect(result.sources).toEqual([]);
    });

    test('should return minimal context with sources', () => {
      const chunks = [
        createMockChunk({ id: 1, text: 'Short content' }),
      ];

      const result = buildMinimalContext(chunks);

      expect(result.sources).toHaveLength(1);
      expect(result.sources[0].citationId).toBe('[S1]');
      expect(result.context).toContain('[S1]');
    });

    test('should truncate excerpt to 200 chars', () => {
      const longText = 'X'.repeat(300);
      const chunks = [createMockChunk({ text: longText })];

      const result = buildMinimalContext(chunks);

      expect(result.sources[0].relevantExcerpt.length).toBe(200);
    });
  });

  describe('Constants', () => {
    test('should export MAX_CONTEXT_TOKENS', () => {
      expect(MAX_CONTEXT_TOKENS).toBeDefined();
      expect(typeof MAX_CONTEXT_TOKENS).toBe('number');
      expect(MAX_CONTEXT_TOKENS).toBeGreaterThan(0);
    });

    test('should export DEFAULT_CITATION_PREFIX', () => {
      expect(DEFAULT_CITATION_PREFIX).toBe('S');
    });
  });
});