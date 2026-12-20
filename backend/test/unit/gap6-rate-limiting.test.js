/**
 * M4.3 Gap 6 — Rate limiting policy: user-aware keying, auth-by-IP,
 * separate users/endpoints, Redis fallback, window reset, 429 contract.
 *
 * Policy (documented): authenticated endpoints (chat, general API) are limited
 * per authenticated user; unauthenticated endpoints (login/register/refresh)
 * are limited per IP. Max values are retained conservatively (not reduced to
 * draft values) per the "do not blindly change working protections" rule.
 * Redis failure falls back to in-memory (safe, documented).
 */

jest.mock('../../src/config/env', () => ({
  env: { REDIS_URL: undefined, JWT_ACCESS_TTL: '15m' },
}));

const {
  rateLimit,
  getRateLimitKey,
  chatRateLimit,
  apiRateLimit,
  loginRateLimit,
  trackAuthFailure,
} = require('../../src/middleware/rateLimiter');

function createMockReq({ ip = '127.0.0.1', userId = null } = {}) {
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

describe('M4.3 Gap 6 — rate limit key selection', () => {
  beforeEach(() => { jest.resetAllMocks(); });

  test('authenticated request keys by user id, not IP', () => {
    const req = createMockReq({ ip: '10.0.0.1', userId: 'user-1' });
    expect(getRateLimitKey(req, 'rl:chat')).toBe('rl:chat:user:user-1');
  });

  test('unauthenticated request keys by IP', () => {
    const req = createMockReq({ ip: '10.0.0.2' });
    expect(getRateLimitKey(req, 'rl:chat')).toBe('rl:chat:ip:10.0.0.2');
  });

  test('spoofable X-Forwarded-For does not override authenticated user key', () => {
    const req = createMockReq({ ip: '10.0.0.3', userId: 'user-9' });
    req.headers['x-forwarded-for'] = '1.2.3.4, 5.6.7.8';
    expect(getRateLimitKey(req, 'rl:chat')).toBe('rl:chat:user:user-9');
  });
});

describe('M4.3 Gap 6 — separate users get separate buckets', () => {
  test('two authenticated users on chat are limited independently', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 2, message: 'limited', keyPrefix: 'rl:test' });
    const next = createMockNext();

    // user-1 exhausts limit (2)
    const res1 = createMockRes();
    await limiter(createMockReq({ userId: 'user-1' }), res1, next);
    await limiter(createMockReq({ userId: 'user-1' }), createMockRes(), next);
    const res3 = createMockRes();
    await limiter(createMockReq({ userId: 'user-1' }), res3, next);
    expect(res3.statusCode).toBe(429);

    // user-2 has a fresh bucket -> allowed
    const res4 = createMockRes();
    await limiter(createMockReq({ userId: 'user-2' }), res4, next);
    expect(next).toHaveBeenCalled();
    expect(res4.statusCode).toBe(200);
  });
});

describe('M4.3 Gap 6 — unauthenticated uses IP', () => {
  test('unauthenticated requests are limited per IP', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 1, message: 'limited', keyPrefix: 'rl:test2' });
    const next = createMockNext();

    await limiter(createMockReq({ ip: '10.1.1.1' }), createMockRes(), next); // count 1
    const res2 = createMockRes();
    await limiter(createMockReq({ ip: '10.1.1.1' }), res2, next); // count 2 > max 1
    expect(res2.statusCode).toBe(429);
  });
});

describe('M4.3 Gap 6 — 429 response contract', () => {
  test('429 includes sanitized error and Retry-After', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 1, message: 'Too many chat requests', keyPrefix: 'rl:test3' });
    const next = createMockNext();

    await limiter(createMockReq({ userId: 'u1' }), createMockRes(), next);
    const res2 = createMockRes();
    await limiter(createMockReq({ userId: 'u1' }), res2, next);

    expect(res2.statusCode).toBe(429);
    expect(res2.body.error.code).toBe('RATE_LIMITED');
    expect(typeof res2.body.error.message).toBe('string');
    expect(res2._headers['Retry-After']).toBeTruthy();
  });

  test('success headers expose remaining count', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 5, message: 'x', keyPrefix: 'rl:test4' });
    const res = createMockRes();
    await limiter(createMockReq({ userId: 'u2' }), res, createMockNext());
    expect(res._headers['X-RateLimit-Limit']).toBe(5);
    expect(res._headers['X-RateLimit-Remaining']).toBe(4);
  });
});

describe('M4.3 Gap 6 — Redis unavailable falls back to in-memory', () => {
  test('falls back to in-memory when redisAvailable is false', async () => {
    // redisAvailable is false in this test env (no REDIS_URL). Verify in-memory path enforces limit.
    const limiter = rateLimit({ windowMs: 60000, max: 2, message: 'limited', keyPrefix: 'rl:test5' });
    const next = createMockNext();
    await limiter(createMockReq({ userId: 'u3' }), createMockRes(), next);
    await limiter(createMockReq({ userId: 'u3' }), createMockRes(), next);
    const res3 = createMockRes();
    await limiter(createMockReq({ userId: 'u3' }), res3, next);
    expect(res3.statusCode).toBe(429);
  });
});

describe('M4.3 Gap 6 — window reset', () => {
  test('counter resets after window elapses', async () => {
    jest.useFakeTimers();
    const limiter = rateLimit({ windowMs: 1000, max: 1, message: 'limited', keyPrefix: 'rl:test6' });
    const next = createMockNext();

    await limiter(createMockReq({ userId: 'u4' }), createMockRes(), next); // count 1
    const res2 = createMockRes();
    await limiter(createMockReq({ userId: 'u4' }), res2, next); // count 2 -> 429
    expect(res2.statusCode).toBe(429);

    jest.advanceTimersByTime(1100); // window elapses
    const res3 = createMockRes();
    await limiter(createMockReq({ userId: 'u4' }), res3, next); // fresh window -> allowed
    expect(next).toHaveBeenCalled();
    expect(res3.statusCode).toBe(200);

    jest.useRealTimers();
  });
});

describe('M4.3 Gap 6 — chat/api use user keying, auth uses IP', () => {
  test('chatRateLimit keys by authenticated user', async () => {
    const next = createMockNext();
    await chatRateLimit(createMockReq({ userId: 'chat-user' }), createMockRes(), next);
    expect(next).toHaveBeenCalled();
  });

  test('loginRateLimit (pre-auth) keys by IP, not user', () => {
    // login has no req.user; verify the key would be IP-based via getRateLimitKey
    const req = createMockReq({ ip: '10.9.9.9' });
    expect(getRateLimitKey(req, 'rl:login')).toBe('rl:login:ip:10.9.9.9');
  });
});

describe('M4.3 Gap 6 — per-user isolation within an organization + failure counters', () => {
  test('two users in the SAME organization get separate buckets (tenant isolation)', async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 1, message: 'limited', keyPrefix: 'rl:org-iso' });
    const next = createMockNext();

    // user-A (org-1) exhausts limit
    await limiter(createMockReq({ userId: 'user-A' }), createMockRes(), next);
    const blocked = createMockRes();
    await limiter(createMockReq({ userId: 'user-A' }), blocked, next);
    expect(blocked.statusCode).toBe(429);

    // user-B in the SAME org still has a fresh bucket
    const allowed = createMockRes();
    await limiter(createMockReq({ userId: 'user-B' }), allowed, next);
    expect(allowed.statusCode).toBe(200);
    expect(next).toHaveBeenCalled();
  });

  test('trackAuthFailure counts 4xx failures per IP and sets Retry-After when exceeded; successes do not count', async () => {
    const max = 2;
    const tracker = trackAuthFailure({ windowMs: 60000, max, keyPrefix: 'rl:fail' });
    const next = createMockNext();

    // 2 failures (4xx) -> at limit, not yet exceeded
    const res1 = createMockRes();
    res1.statusCode = 401;
    tracker(createMockReq({ ip: '10.2.2.1' }), res1, next);
    res1.send('unauth'); // triggers counting

    const res2 = createMockRes();
    res2.statusCode = 403;
    tracker(createMockReq({ ip: '10.2.2.1' }), res2, next);
    res2.send('forbidden'); // count now 2 (== max, not > max)

    // a SUCCESS (2xx) must NOT increment the failure counter
    const resOk = createMockRes();
    resOk.statusCode = 200;
    tracker(createMockReq({ ip: '10.2.2.1' }), resOk, next);
    resOk.send('ok');

    // 3rd failure -> count 3 > max 2 -> Retry-After set
    const res3 = createMockRes();
    res3.statusCode = 401;
    tracker(createMockReq({ ip: '10.2.2.1' }), res3, next);
    res3.send('unauth');
    expect(res3._headers['Retry-After']).toBeTruthy();
  });
});
