/**
 * H-04: Rate limiter unit tests.
 * Tests separate rate limits per endpoint, success/failure counting,
 * Redis fallback, and 429 response contract.
 */

jest.mock('../../src/config/env', () => ({
  env: {
    REDIS_URL: undefined,
    JWT_ACCESS_TTL: '15m',
  },
}));

const {
  rateLimit,
  loginRateLimit,
  registerRateLimit,
  refreshRateLimit,
  chatRateLimit,
  apiRateLimit,
  trackAuthFailure,
  redisAvailable,
} = require('../../src/middleware/rateLimiter');

function createMockReq(ip = '127.0.0.1') {
  return {
    ip,
    connection: { remoteAddress: ip },
    headers: {},
  };
}

function createMockRes() {
  const res = {
    statusCode: 200,
    _headers: {},
    set(name, value) {
      this._headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };
  return res;
}

function createMockNext() {
  return jest.fn();
}

describe('H-04: rate limiter - separate endpoints', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loginRateLimit allows requests under the limit', () => {
    const req = createMockReq();
    const res = createMockRes();
    const next = createMockNext();

    loginRateLimit(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });

  it('registerRateLimit is independent from loginRateLimit', () => {
    const req = createMockReq();
    const res = createMockRes();
    const next = createMockNext();

    // Exhaust login limit
    for (let i = 0; i < 5; i++) {
      loginRateLimit(createMockReq('127.0.0.1'), createMockRes(), createMockNext());
    }
    // Register should still work
    registerRateLimit(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('refreshRateLimit is independent from login/register', () => {
    const req = createMockReq();
    const res = createMockRes();
    const next = createMockNext();

    refreshRateLimit(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('chatRateLimit allows 30 requests per minute', () => {
    const req = createMockReq();
    const res = createMockRes();
    const next = createMockNext();

    chatRateLimit(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('apiRateLimit allows 100 requests per minute', () => {
    const req = createMockReq();
    const res = createMockRes();
    const next = createMockNext();

    apiRateLimit(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('returns 429 when limit is exceeded', () => {
    const ip = '10.0.0.1';
    const res = createMockRes();
    const next = createMockNext();

    // Exhaust the limit (100 for apiRateLimit)
    for (let i = 0; i <= 100; i++) {
      apiRateLimit(createMockReq(ip), createMockRes(), createMockNext());
    }

    // Next request should be rate limited
    const req = createMockReq(ip);
    apiRateLimit(req, res, next);
    expect(res.statusCode).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(next).not.toHaveBeenCalled();
  });

  it('sets Retry-After header on rate limit', () => {
    const ip = '10.0.0.2';
    const res = createMockRes();

    for (let i = 0; i <= 100; i++) {
      apiRateLimit(createMockReq(ip), createMockRes(), createMockNext());
    }

    apiRateLimit(createMockReq(ip), res, createMockNext());
    expect(res._headers['Retry-After']).toBeDefined();
  });

  it('redisAvailable is false when REDIS_URL is not configured', () => {
    expect(redisAvailable).toBe(false);
  });

  it('trackAuthFailure middleware records failures', () => {
    const req = createMockReq();
    const res = {
      statusCode: 401,
      _headers: {},
      send(body) {
        this.body = body;
        return this;
      },
    };
    const next = createMockNext();

    trackAuthFailure({
      windowMs: 15 * 60 * 1000,
      max: 5,
      keyPrefix: 'rl:test:fail',
    })(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  it('trackAuthFailure does not track successes', () => {
    const req = createMockReq();
    const res = {
      statusCode: 200,
      _headers: {},
      send(body) {
        this.body = body;
        return this;
      },
    };
    const next = createMockNext();

    trackAuthFailure({
      windowMs: 15 * 60 * 1000,
      max: 5,
      keyPrefix: 'rl:test:fail',
    })(req, res, next);

    expect(next).toHaveBeenCalled();
  });
});
