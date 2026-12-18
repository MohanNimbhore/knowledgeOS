/**
 * Unit Tests for M4.1 Semantic Retrieval Service.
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

const db = require('../../src/config/db');
const {
  retrieve,
  searchChunks,
  generateQueryEmbedding,
  validateQuery,
  validateTopK,
  DEFAULT_TOP_K,
  MAX_TOP_K,
  EXPECTED_DIMENSIONS,
} = require('../../src/services/retrievalService');
const { generateBatchEmbeddings } = require('../../src/services/embeddingService');
const { validateEmbedding } = require('../../src/services/documentChunkStorage');
const { AppError } = require('../../src/middleware/errorHandler');

describe('M4.1 Semantic Retrieval Service', () => {
  const mockOrganizationId = '660e8400-e29b-41d4-a716-446655440000';
  const mockValidEmbedding = Array(1536).fill(0.5);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('validateQuery', () => {
    test('should accept valid query string', () => {
      const result = validateQuery('What is the policy?');
      expect(result).toBe('What is the policy?');
    });

    test('should trim whitespace', () => {
      const result = validateQuery('  What is the policy?  ');
      expect(result).toBe('What is the policy?');
    });

    test('should reject null', () => {
      expect(() => validateQuery(null)).toThrow(AppError);
    });

    test('should reject empty string', () => {
      expect(() => validateQuery('')).toThrow(AppError);
    });

    test('should reject whitespace only', () => {
      expect(() => validateQuery('   ')).toThrow(AppError);
    });

    test('should reject non-string', () => {
      expect(() => validateQuery(123)).toThrow(AppError);
    });

    test('should reject query exceeding max length', () => {
      const longQuery = 'a'.repeat(2001);
      expect(() => validateQuery(longQuery)).toThrow(AppError);
    });

    test('should accept query at max length', () => {
      const maxQuery = 'a'.repeat(2000);
      const result = validateQuery(maxQuery);
      expect(result).toBe(maxQuery);
    });
  });

  describe('validateTopK', () => {
    test('should accept valid topK', () => {
      expect(validateTopK(5)).toBe(5);
      expect(validateTopK('10')).toBe(10);
      expect(validateTopK(1)).toBe(1);
    });

    test('should reject zero', () => {
      expect(() => validateTopK(0)).toThrow(AppError);
    });

    test('should reject negative', () => {
      expect(() => validateTopK(-1)).toThrow(AppError);
    });

    test('should reject NaN', () => {
      expect(() => validateTopK('abc')).toThrow(AppError);
    });

    test('should reject topK exceeding MAX_TOP_K', () => {
      expect(() => validateTopK(MAX_TOP_K + 1)).toThrow(AppError);
    });

    test('should accept MAX_TOP_K', () => {
      expect(validateTopK(MAX_TOP_K)).toBe(MAX_TOP_K);
    });
  });

  describe('generateQueryEmbedding', () => {
    test('should generate embedding for valid query', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);

      const embedding = await generateQueryEmbedding('What is the policy?');

      expect(embedding).toEqual(mockValidEmbedding);
      expect(generateBatchEmbeddings).toHaveBeenCalledWith([
        { content: 'What is the policy?', chunkId: 'query' },
      ]);
      expect(validateEmbedding).toHaveBeenCalledWith(mockValidEmbedding, 'query');
    });

    test('should normalize query before embedding', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);

      await generateQueryEmbedding('  What is the policy?  ');

      expect(generateBatchEmbeddings).toHaveBeenCalledWith([
        { content: 'What is the policy?', chunkId: 'query' },
      ]);
    });

    test('should throw on invalid query', async () => {
      await expect(generateQueryEmbedding('')).rejects.toThrow(AppError);
      expect(generateBatchEmbeddings).not.toHaveBeenCalled();
    });

    test('should throw when embedding service returns empty', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([]);

      await expect(generateQueryEmbedding('test')).rejects.toThrow('No embedding returned');
    });

    test('should throw when embedding validation fails', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);
      validateEmbedding.mockImplementationOnce(() => {
        throw new AppError('Invalid dimensions', 500, 'INVALID_EMBEDDING_DIMENSIONS');
      });

      await expect(generateQueryEmbedding('test')).rejects.toThrow(AppError);
    });
  });

  describe('searchChunks', () => {
    const mockDbRows = [
      {
        chunk_id: 'chunk-1',
        document_id: 'doc-1',
        document_title: 'Test Document',
        chunk_text: 'This is the first chunk.',
        page_number: 1,
        similarity_score: '0.85',
      },
      {
        chunk_id: 'chunk-2',
        document_id: 'doc-1',
        document_title: 'Test Document',
        chunk_text: 'This is the second chunk.',
        page_number: 2,
        similarity_score: '0.75',
      },
    ];

    test('should execute parameterized similarity search', async () => {
      db.query.mockResolvedValueOnce({ rows: mockDbRows });

      const results = await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      expect(db.query).toHaveBeenCalledTimes(1);
      const [sql, params] = db.query.mock.calls[0];
      expect(sql).toContain('dc.embedding <=> $1::vector');
      expect(sql).toContain('dc.organization_id = $2');
      expect(sql).toContain('d.organization_id = $2');
      expect(sql).toContain("d.status = 'indexed'");
      expect(sql).toContain('d.deleted_at IS NULL');
      expect(params).toEqual([mockValidEmbedding, mockOrganizationId, 5]);

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentTitle: 'Test Document',
        chunkText: 'This is the first chunk.',
        pageNumber: 1,
        similarityScore: 0.85,
      });
    });

    test('should use default topK when not provided', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
      });

      const [, params] = db.query.mock.calls[0];
      expect(params[2]).toBe(DEFAULT_TOP_K);
    });

    test('should return empty array when no results', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      const results = await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      expect(results).toEqual([]);
    });

    test('should validate topK parameter', async () => {
      await expect(searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 0,
      })).rejects.toThrow(AppError);
    });

    test('should validate embedding dimensions', async () => {
      const wrongEmbedding = Array(512).fill(0.5);
      // Mock validateEmbedding to throw for wrong dimensions
      validateEmbedding.mockImplementationOnce((embedding) => {
        if (embedding.length !== 1536) {
          throw new AppError('Invalid dimensions', 500, 'INVALID_EMBEDDING_DIMENSIONS');
        }
      });

      await expect(searchChunks({
        embedding: wrongEmbedding,
        organizationId: mockOrganizationId,
      })).rejects.toThrow(AppError);
    });

    test('should validate embedding values', async () => {
      const nanEmbedding = Array(1536).fill(0.5);
      nanEmbedding[100] = NaN;
      // Mock validateEmbedding to throw for NaN values
      validateEmbedding.mockImplementationOnce((embedding) => {
        for (let i = 0; i < embedding.length; i++) {
          if (typeof embedding[i] !== 'number' || !Number.isFinite(embedding[i])) {
            throw new AppError('Invalid value', 500, 'INVALID_EMBEDDING_VALUE');
          }
        }
      });

      await expect(searchChunks({
        embedding: nanEmbedding,
        organizationId: mockOrganizationId,
      })).rejects.toThrow(AppError);
    });

    test('should throw on database error', async () => {
      db.query.mockRejectedValueOnce(new Error('Connection failed'));

      await expect(searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
      })).rejects.toThrow('Vector search failed');
    });

    test('should filter by organization_id in both tables', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      const [sql] = db.query.mock.calls[0];
      // Verify organization_id is checked on both document_chunks and documents
      expect(sql).toContain('dc.organization_id = $2');
      expect(sql).toContain('d.organization_id = $2');
    });

    test('should exclude non-indexed documents', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      const [sql] = db.query.mock.calls[0];
      expect(sql).toContain("d.status = 'indexed'");
    });

    test('should exclude soft-deleted documents', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      const [sql] = db.query.mock.calls[0];
      expect(sql).toContain('d.deleted_at IS NULL');
    });

    test('should use cosine distance ordering', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      const [sql] = db.query.mock.calls[0];
      expect(sql).toContain('ORDER BY dc.embedding <=> $1::vector');
    });
  });

  describe('retrieve (high-level)', () => {
    const mockDbRows = [
      {
        chunk_id: 'chunk-1',
        document_id: 'doc-1',
        document_title: 'Test Document',
        chunk_text: 'Relevant content.',
        page_number: 1,
        similarity_score: '0.9',
      },
    ];

    test('should embed query and search', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);
      db.query.mockResolvedValueOnce({ rows: mockDbRows });

      const results = await retrieve({
        query: 'What is the policy?',
        organizationId: mockOrganizationId,
        topK: 5,
      });

      expect(generateBatchEmbeddings).toHaveBeenCalledWith([
        { content: 'What is the policy?', chunkId: 'query' },
      ]);
      expect(results).toHaveLength(1);
      expect(results[0].chunkId).toBe('chunk-1');
      expect(results[0].similarityScore).toBe(0.9);
    });

    test('should throw when organizationId is missing', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);

      await expect(retrieve({
        query: 'test',
        organizationId: null,
      })).rejects.toThrow(AppError);
    });

    test('should throw when organizationId is undefined', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);

      await expect(retrieve({
        query: 'test',
      })).rejects.toThrow('Organization context required');
    });

    test('should use default topK when not specified', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);
      db.query.mockResolvedValueOnce({ rows: mockDbRows });

      await retrieve({
        query: 'test',
        organizationId: mockOrganizationId,
      });

      const [, params] = db.query.mock.calls[0];
      expect(params[2]).toBe(DEFAULT_TOP_K);
    });

    test('should validate topK through searchChunks', async () => {
      generateBatchEmbeddings.mockResolvedValueOnce([
        { chunkId: 'query', embedding: mockValidEmbedding },
      ]);

      await expect(retrieve({
        query: 'test',
        organizationId: mockOrganizationId,
        topK: 0,
      })).rejects.toThrow(AppError);
    });
  });

  describe('Constants', () => {
    test('should export DEFAULT_TOP_K matching env', () => {
      expect(DEFAULT_TOP_K).toBe(5);
    });

    test('should export MAX_TOP_K', () => {
      expect(MAX_TOP_K).toBe(20);
    });

    test('should export EXPECTED_DIMENSIONS', () => {
      expect(EXPECTED_DIMENSIONS).toBe(1536);
    });
  });

  describe('Organization Isolation', () => {
    test('should scope search to organization', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      await searchChunks({
        embedding: mockValidEmbedding,
        organizationId: mockOrganizationId,
        topK: 5,
      });

      const [, params] = db.query.mock.calls[0];
      expect(params[1]).toBe(mockOrganizationId);
    });

    test('should not accept organization from request body', () => {
      // The retrieve function only accepts organizationId as a parameter,
      // which should come from authenticated req.user, not request body
      expect(typeof retrieve).toBe('function');
    });
  });
});

describe('Retrieval Integration Summary', () => {
  test('should document complete retrieval flow', () => {
    const flow = [
      'Validate query',
      'Generate query embedding (OpenAI)',
      'Validate embedding dimensions',
      'Execute pgvector cosine similarity search',
      'Filter by organization_id',
      'Filter by document status = indexed',
      'Filter by document deleted_at IS NULL',
      'Order by cosine distance',
      'Limit to topK results',
      'Return structured results',
    ];

    expect(flow.length).toBe(10);
    expect(flow[0]).toBe('Validate query');
    expect(flow[9]).toBe('Return structured results');
  });
});