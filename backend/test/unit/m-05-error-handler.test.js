/**
 * M-05: Error Response Stack Trace Exposure tests
 * Verifies stack traces are never exposed in API responses
 */

describe('M-05: Error response stack trace', () => {
  it('does not include stack trace in error response', () => {
    const { errorHandler } = require('../../src/middleware/errorHandler');

    const err = new Error('Test error');
    err.stack = 'Error: Test error\n    at Object.<anonymous> (/internal/path/file.js:10:5)';
    err.statusCode = 500;
    err.code = 'INTERNAL_SERVER_ERROR';
    err.isOperational = true;

    const req = { requestId: 'test-request-id' };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    const response = res.json.mock.calls[0][0];
    expect(response.error.stack).toBeUndefined();
    expect(response.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(response.error.message).toBe('Test error');
    expect(response.error.requestId).toBe('test-request-id');
  });

  it('includes request ID in error response when available', () => {
    const { errorHandler } = require('../../src/middleware/errorHandler');

    const err = new Error('Test error');
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    err.isOperational = true;

    const req = { requestId: 'req-123' };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    errorHandler(err, req, res, next);

    const response = res.json.mock.calls[0][0];
    expect(response.error.requestId).toBe('req-123');
  });

  it('does not expose internal paths in error messages', () => {
    const { errorHandler } = require('../../src/middleware/errorHandler');

    const err = new Error('ENOENT: no such file or directory, open \'/secret/internal/config.json\'');
    err.statusCode = 500;
    err.code = 'INTERNAL_SERVER_ERROR';
    err.isOperational = false;

    const req = {};
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    errorHandler(err, req, res, next);

    const response = res.json.mock.calls[0][0];
    expect(response.error.message).toBe('Internal server error');
    expect(response.error.message).not.toContain('/secret/internal/');
    expect(response.error.stack).toBeUndefined();
  });
});
