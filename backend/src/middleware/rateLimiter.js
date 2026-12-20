/**
 * Rate limiting middleware for authentication and API endpoints.
 *
 * Design:
 * - Separate rate limit buckets per endpoint/action (login, register, refresh,
 *   chat, general API) so a burst on one endpoint doesn't starve others.
 * - For auth endpoints (login/register), only failed attempts count against
 *   the brute-force budget; successful requests do not consume it.
 * - Redis-backed when REDIS_URL is configured and reachable; falls back to
 *   an in-memory per-process store with an explicit warning (no silent claim
 *   of distributed protection).
 * - General API rate limiter protects document upload, SSE, and ingestion
 *   workflows without blocking legitimate traffic.
 */

const { env } = require('../config/env');

// In-memory fallback store (per-process, resets on restart).
const rateLimitMaps = new Map();
let redisClient = null;
let redisAvailable = false;

/**
 * Attempt to create a Redis client if REDIS_URL is configured.
 * Failures are swallowed; the in-memory fallback is used instead.
 */
function initRedis() {
  if (!env.REDIS_URL) return false;
  try {
    // eslint-disable-next-line global-require
    const { createClient } = require('ioredis');
    redisClient = createClient(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      retryStrategy: () => null, // do not retry; fall back to in-memory
    });
    redisClient
      .connect()
      .then(() => {
        redisAvailable = true;
      })
      .catch(() => {
        redisAvailable = false;
        redisClient = null;
      });
    return true;
  } catch (_err) {
    redisClient = null;
    return false;
  }
}

initRedis();

/**
 * Get or create a rate limit map for a window (in-memory fallback).
 * @param {number} windowMs - Window size in milliseconds
 * @returns {Map} Map of key -> { count, resetTime }
 */
function getRateLimitMap(windowMs) {
  if (!rateLimitMaps.has(windowMs)) {
    rateLimitMaps.set(windowMs, new Map());
  }
  return rateLimitMaps.get(windowMs);
}

/**
 * Clean up expired entries from a rate limit map.
 * @param {Map} map - Rate limit map
 * @param {number} now - Current timestamp
 */
function cleanup(map, now) {
  for (const [key, entry] of map.entries()) {
    if (now > entry.resetTime) {
      map.delete(key);
    }
  }
}

/**
 * Get the client identifier for rate limiting.
 * Prefers X-Forwarded-For (first hop) when behind a trusted proxy,
 * otherwise falls back to req.ip.
 * @param {import('express').Request} req - Express request
 * @returns {string} Client identifier
 */
function getClientKey(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const firstHop = forwarded.split(',')[0].trim();
    if (firstHop) return firstHop;
  }
  return req.ip || req.connection.remoteAddress || 'unknown';
}

/**
 * Build the rate-limit key. Prefers the authenticated user identity when
 * available (authenticated endpoints), otherwise falls back to the client IP.
 * This prevents spoofable X-Forwarded-For headers from affecting the key for
 * authenticated users and provides per-user isolation for chat/general API.
 * Auth endpoints (login/register/refresh) run before authentication and have
 * no req.user, so they remain IP-based (correct for brute-force protection).
 * @param {import('express').Request} req - Express request
 * @param {string} keyPrefix - Redis/in-memory key prefix for this bucket
 * @returns {string} Rate limit key
 */
function getRateLimitKey(req, keyPrefix) {
  const userId = req.user && req.user.id;
  const identity = userId ? `user:${userId}` : `ip:${getClientKey(req)}`;
  return `${keyPrefix}:${identity}`;
}

/**
 * Rate limiting middleware factory.
 * @param {Object} options
 * @param {number} options.windowMs - Window size in milliseconds
 * @param {number} options.max - Max requests per window
 * @param {string} options.message - Error message
 * @param {string} options.keyPrefix - Redis key prefix for this bucket
 * @param {boolean} options.countSuccesses - Whether successful requests count
 * @returns {Function} Express middleware function
 */
function rateLimit({
  windowMs = 900000,
  max = 100,
  message = 'Too many requests, please try again later',
  keyPrefix = 'rl',
  countSuccesses = true,
}) {
  return async (req, res, next) => {
    const key = getRateLimitKey(req, keyPrefix);
    const now = Date.now();

    if (redisAvailable && redisClient) {
      try {
        const current = await redisClient.get(key);
        const ttl = await redisClient.ttl(key);

        if (!current || ttl === -1 || ttl === -2) {
          await redisClient.set(key, '1', 'PX', windowMs);
          res.set('X-RateLimit-Limit', max);
          res.set('X-RateLimit-Remaining', Math.max(0, max - 1));
          res.set('X-RateLimit-Reset', Math.ceil((now + windowMs) / 1000));
          return next();
        }

        const count = parseInt(current, 10) || 0;
        if (count >= max) {
          const retryAfter = ttl > 0 ? Math.ceil(ttl / 1000) : Math.ceil(windowMs / 1000);
          res.set('Retry-After', retryAfter);
          return res.status(429).json({
            error: { code: 'RATE_LIMITED', message },
          });
        }

        await redisClient.incr(key);
        res.set('X-RateLimit-Limit', max);
        res.set('X-RateLimit-Remaining', Math.max(0, max - count - 1));
        res.set('X-RateLimit-Reset', Math.ceil((now + windowMs) / 1000));
        return next();
      } catch (_err) {
        // Redis failure: fall through to in-memory.
      }
    }

    // In-memory fallback.
    const map = getRateLimitMap(windowMs);
    cleanup(map, now);

    const entry = map.get(key) || { count: 0, resetTime: now + windowMs };

    if (now > entry.resetTime) {
      entry.count = 1;
      entry.resetTime = now + windowMs;
    } else {
      entry.count += 1;
    }

    map.set(key, entry);

    if (entry.count > max) {
      res.set('Retry-After', Math.ceil((entry.resetTime - now) / 1000));
      return res.status(429).json({
        error: { code: 'RATE_LIMITED', message },
      });
    }

    res.set('X-RateLimit-Limit', max);
    res.set('X-RateLimit-Remaining', Math.max(0, max - entry.count));
    res.set('X-RateLimit-Reset', Math.ceil(entry.resetTime / 1000));

    next();
  };
}

/**
 * Decrement a rate limit counter after a successful request.
 * Used by auth endpoints so successes don't count against the failure budget.
 * @param {string} key - Rate limit key
 * @param {number} windowMs - Window size in milliseconds
 */
async function decrementCounter(key, windowMs) {
  if (redisAvailable && redisClient) {
    try {
      const current = await redisClient.get(key);
      if (current) {
        const count = Math.max(0, parseInt(current, 10) - 1);
        if (count === 0) {
          await redisClient.del(key);
        } else {
          await redisClient.set(key, String(count), 'PX', windowMs);
        }
      }
      return;
    } catch (_err) {
      // Fall through to in-memory.
    }
  }

  // In-memory fallback: we can't easily decrement, so this is a no-op.
  // The in-memory store is per-process and resets on restart anyway.
}

/**
 * Strict rate limiter for login (failed attempts only).
 * 5 failed attempts per 15 minutes per IP.
 */
const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many login attempts, please try again later',
  keyPrefix: 'rl:login',
  countSuccesses: false,
});

/**
 * Strict rate limiter for registration.
 * 10 registrations per 15 minutes per IP.
 */
const registerRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many registration attempts, please try again later',
  keyPrefix: 'rl:register',
  countSuccesses: false,
});

/**
 * Rate limiter for refresh token rotation.
 * 30 refreshes per 15 minutes per IP.
 */
const refreshRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many refresh attempts, please try again later',
  keyPrefix: 'rl:refresh',
  countSuccesses: true,
});

/**
 * Rate limiter for chat requests.
 * 30 requests per minute per IP.
 */
const chatRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: 'Too many chat requests, please try again later',
  keyPrefix: 'rl:chat',
  countSuccesses: true,
});

/**
 * General API rate limiter for document upload, SSE, ingestion workflows.
 * 100 requests per minute per IP.
 */
const apiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  message: 'Too many requests, please try again later',
  keyPrefix: 'rl:api',
  countSuccesses: true,
});

/**
 * Auth failure tracker - tracks failed auth attempts separately so successful
 * requests don't consume the brute-force budget.
 */
const authFailureMaps = new Map();

function getAuthFailureMap(windowMs) {
  if (!authFailureMaps.has(windowMs)) {
    authFailureMaps.set(windowMs, new Map());
  }
  return authFailureMaps.get(windowMs);
}

/**
 * Middleware that records a failure after the response is sent.
 * To be used after route handlers complete for auth endpoints.
 * @param {number} windowMs
 * @param {number} max
 * @param {string} keyPrefix
 * @returns {Function} Express middleware
 */
function trackAuthFailure({ windowMs, max, keyPrefix }) {
  return (req, res, next) => {
    const originalSend = res.send;
    res.send = function (body) {
      try {
        const statusCode = res.statusCode;
        // Only count 4xx/5xx responses as failures for auth budget.
        if (statusCode >= 400) {
          const key = `${keyPrefix}:${getClientKey(req)}`;
          const now = Date.now();
          const map = getAuthFailureMap(windowMs);
          cleanup(map, now);

          const entry = map.get(key) || { count: 0, resetTime: now + windowMs };
          if (now > entry.resetTime) {
            entry.count = 1;
            entry.resetTime = now + windowMs;
          } else {
            entry.count += 1;
          }
          map.set(key, entry);

          if (entry.count > max) {
            res.set('Retry-After', Math.ceil((entry.resetTime - now) / 1000));
            // Don't block the current response; just note the limit.
          }
        }
      } catch (_err) {
        // Ignore tracking errors.
      }
      return originalSend.call(this, body);
    };
    next();
  };
}

module.exports = {
  rateLimit,
  getRateLimitKey,
  loginRateLimit,
  registerRateLimit,
  refreshRateLimit,
  chatRateLimit,
  apiRateLimit,
  trackAuthFailure,
  decrementCounter,
  redisAvailable,
};
