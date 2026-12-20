/**
 * M-11: Request ID Propagation tests
 * Verifies request ID generation, validation, and propagation
 */

const {
  requestIdMiddleware,
  getRequestId,
  getDownstreamHeaders,
  isValidRequestId,
} = require('../../src/middleware/requestId');

describe('M-11: Request ID propagation', () => {
  describe('isValidRequestId', () => {
    it('accepts valid UUIDs', () => {
      expect(isValidRequestId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    });

    it('accepts safe alphanumeric strings', () => {
      expect(isValidRequestId('req-123-abc')).toBe(true);
      expect(isValidRequestId('req_123')).toBe(true);
    });

    it('rejects empty strings', () => {
      expect(isValidRequestId('')).toBe(false);
      expect(isValidRequestId(null)).toBe(false);
      expect(isValidRequestId(undefined)).toBe(false);
    });

    it('rejects strings with unsafe characters', () => {
      expect(isValidRequestId('../../etc/passwd')).toBe(false);
      expect(isValidRequestId('<script>')).toBe(false);
      expect(isValidRequestId('a'.repeat(200))).toBe(false);
    });
  });

  describe('requestIdMiddleware', () => {
    it('generates a new request ID when none provided', () => {
      const req = { headers: {} };
      const res = { setHeader: jest.fn() };
      const next = jest.fn();

      requestIdMiddleware(req, res, next);

      expect(req.requestId).toBeDefined();
      expect(typeof req.requestId).toBe('string');
      expect(res.setHeader).toHaveBeenCalledWith('X-Request-Id', req.requestId);
      expect(next).toHaveBeenCalled();
    });

    it('uses valid incoming request ID', () => {
      const req = { headers: { 'x-request-id': '550e8400-e29b-41d4-a716-446655440000' } };
      const res = { setHeader: jest.fn() };
      const next = jest.fn();

      requestIdMiddleware(req, res, next);

      expect(req.requestId).toBe('550e8400-e29b-41d4-a716-446655440000');
    });

    it('rejects invalid incoming request ID and generates new one', () => {
      const req = { headers: { 'x-request-id': '../../etc/passwd' } };
      const res = { setHeader: jest.fn() };
      const next = jest.fn();

      requestIdMiddleware(req, res, next);

      expect(req.requestId).not.toBe('../../etc/passwd');
      expect(isValidRequestId(req.requestId)).toBe(true);
    });
  });

  describe('getDownstreamHeaders', () => {
    it('returns headers with request ID', () => {
      const req = { requestId: 'test-req-123' };
      const headers = getDownstreamHeaders(req);
      expect(headers['X-Request-Id']).toBe('test-req-123');
    });

    it('returns empty headers when no request ID', () => {
      const req = {};
      const headers = getDownstreamHeaders(req);
      expect(headers['X-Request-Id']).toBeUndefined();
    });
  });

  describe('getRequestId', () => {
    it('returns request ID from request object', () => {
      const req = { requestId: 'my-id' };
      expect(getRequestId(req)).toBe('my-id');
    });

    it('returns undefined when no request ID', () => {
      expect(getRequestId({})).toBeUndefined();
    });
  });
});
