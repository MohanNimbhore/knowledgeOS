/**
 * M-10: CORS Origin Validation tests
 * Verifies CORS origin validation against explicit allowlist
 */

describe('M-10: CORS origin validation', () => {
  const cors = require('cors');

  function buildAllowedOrigins(frontendUrl, nodeEnv = 'development') {
    const origins = new Set();
    if (frontendUrl) origins.add(frontendUrl);
    if (nodeEnv !== 'production') {
      origins.add('http://localhost:3000');
      origins.add('http://127.0.0.1:3000');
    }
    return origins;
  }

  function createCorsMiddleware(origins) {
    return cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (origins.has(origin)) return callback(null, origin);
        return callback(new Error('Not allowed by CORS'), false);
      },
      credentials: true,
    });
  }

  function mockRes() {
    return {
      setHeader: jest.fn(),
      getHeader: jest.fn(() => undefined),
      header: jest.fn(),
    };
  }

  it('allows configured frontend origin', () => {
    const origins = buildAllowedOrigins('https://app.example.com', 'production');
    const middleware = createCorsMiddleware(origins);

    const req = { headers: { origin: 'https://app.example.com' } };
    const res = mockRes();
    const next = jest.fn();

    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('rejects untrusted origin', () => {
    const origins = buildAllowedOrigins('https://app.example.com', 'production');
    const middleware = createCorsMiddleware(origins);

    const req = { headers: { origin: 'https://evil.com' } };
    const res = mockRes();
    let callbackError = null;
    const callback = (err) => { callbackError = err; };

    middleware(req, res, callback);
    expect(callbackError).toBeDefined();
    expect(callbackError.message).toBe('Not allowed by CORS');
  });

  it('allows localhost in development', () => {
    const origins = buildAllowedOrigins(undefined, 'development');
    expect(origins.has('http://localhost:3000')).toBe(true);
    expect(origins.has('http://127.0.0.1:3000')).toBe(true);
  });

  it('does not allow localhost in production unless explicitly configured', () => {
    const origins = buildAllowedOrigins(undefined, 'production');
    expect(origins.has('http://localhost:3000')).toBe(false);
  });

  it('allows requests with no origin (curl, mobile apps)', () => {
    const origins = buildAllowedOrigins('https://app.example.com', 'production');
    const middleware = createCorsMiddleware(origins);

    const req = { headers: {} };
    const res = mockRes();
    const next = jest.fn();

    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('never uses wildcard origin with credentials', () => {
    const origins = buildAllowedOrigins('https://app.example.com', 'production');
    expect(origins.has('*')).toBe(false);
  });
});
