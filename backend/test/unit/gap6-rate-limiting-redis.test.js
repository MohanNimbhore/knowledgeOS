/**
 * M4.3 Gap 6 — Rate limiting: Redis-backed path (Redis AVAILABLE).
 * Separate file because rateLimiter initializes Redis at module load; this
 * suite mocks ioredis with REDIS_URL set to exercise the Redis incr/get/set path.
 * Verifies counters live in Redis and 429 is returned after the limit, plus
 * Redis operation failure falls back to in-memory and still enforces.
 */

const mockRedis = {
  store: new Map(),
  incrCalls: 0,
  setCalls: 0,
  failIncr: false,
};

jest.mock('ioredis', () => ({
  createClient: jest.fn(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    get: jest.fn(async (k) => (mockRedis.store.has(k) ? mockRedis.store.get(k) : null)),
    ttl: jest.fn(async () => 60),
    set: jest.fn(async (k, v) => {
      mockRedis.setCalls += 1;
      mockRedis.store.set(k, v);
      return 'OK';
    }),
    incr: jest.fn(async (k) => {
      mockRedis.incrCalls += 1;
      if (mockRedis.failIncr) throw new Error('redis down');
      const n = parseInt(mockRedis.store.get(k) || '0', 10) + 1;
      mockRedis.store.set(k, String(n));
      return n;
    }),
    del: jest.fn(async (k) => { mockRedis.store.delete(k); return 1; }),
  })),
}));

jest.mock('../../src/config/env', () => ({
  env: { REDIS_URL: 'redis://fake:6379', JWT_ACCESS_TTL: '15m' },
}));

const { rateLimit } = require('../../src/middleware/rateLimiter');

function createMockReq({ ip = '127.0.0.1', userId = 'redis-user' } = {}) {
  return {
    ip,
    connection: { remoteAddress: ip },
    headers: {},
    user: userId ? { id: userId, organizationId: 'org-1', role: 'member' } : undefined,
  };
}

function createMockRes() {
  const res = {
    statusCode: 200,
    _headers: {},
    set(name, value) { this._headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
  };
  return res;
}

function createMockNext() { return jest.fn(); }

beforeAll(async () => {
  // allow initRedis()'s connect().then() to settle so redisAvailable flips true
  await new Promise((r) => setImmediate(r));
});

beforeEach(() => {
  mockRedis.store.clear();
  mockRedis.incrCalls = 0;
  mockRedis.setCalls = 0;
  mockRedis.failIncr = false;
});

describe('M4.3 Gap 6 — Redis available path', () => {
  test('uses Redis counters and returns 429 after the limit', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 2, message: 'limited', keyPrefix: 'rl:redis' });
    const next = createMockNext();

    await limiter(createMockReq({ userId: 'u1' }), createMockRes(), next); // count 1
    const res2 = createMockRes();
    await limiter(createMockReq({ userId: 'u1' }), res2, next); // count 2
    expect(res2.statusCode).toBe(200);
    expect(next).toHaveBeenCalled();

    const res3 = createMockRes();
    await limiter(createMockReq({ userId: 'u1' }), res3, next); // count 3 > max 2
    expect(res3.statusCode).toBe(429);
    expect(res3.body.error.code).toBe('RATE_LIMITED');
    expect(res3._headers['Retry-After']).toBeTruthy();

    // The counter was incremented in Redis (incrCalls > 0) and stored there,
    // proving the Redis-backed path was used (not in-memory). The blocked
    // request does not increment (limiter checks the count via GET before INCR),
    // so the stored count equals the max allowed (2).
    expect(mockRedis.incrCalls).toBeGreaterThan(0);
    const key = 'rl:redis:user:u1';
    expect(mockRedis.store.has(key)).toBe(true);
    expect(parseInt(mockRedis.store.get(key), 10)).toBe(2);
  });

  test('separate users have separate Redis keys', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 1, message: 'limited', keyPrefix: 'rl:redis2' });
    const next = createMockNext();

    await limiter(createMockReq({ userId: 'ua' }), createMockRes(), next);
    const blocked = createMockRes();
    await limiter(createMockReq({ userId: 'ua' }), blocked, next);
    expect(blocked.statusCode).toBe(429);

    const allowed = createMockRes();
    await limiter(createMockReq({ userId: 'ub' }), allowed, next);
    expect(allowed.statusCode).toBe(200);
  });

  test('Redis operation failure falls back to in-memory and still enforces the limit', async () => {
    mockRedis.failIncr = true;
    const limiter = rateLimit({ windowMs: 60000, max: 1, message: 'limited', keyPrefix: 'rl:redis3' });
    const next = createMockNext();

    // First request: get returns null (no key) -> set path (works), allowed.
    await limiter(createMockReq({ userId: 'uf' }), createMockRes(), next);
    // Second request: incr throws -> caught -> falls through to in-memory -> 429.
    const res2 = createMockRes();
    await limiter(createMockReq({ userId: 'uf' }), res2, next);
    expect(res2.statusCode).toBe(429);
  });
});
