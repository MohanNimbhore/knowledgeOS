/**
 * Rate limiting middleware for authentication endpoints.
 * Uses a simple in-memory store keyed by IP address.
 */

const rateLimitMaps = new Map();

/**
 * Get or create a rate limit map for a window.
 * @param {string} windowMs - Window size in milliseconds
 * @returns {Map} Map of IP -> { count, resetTime }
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
  for (const [ip, entry] of map.entries()) {
    if (now > entry.resetTime) {
      map.delete(ip);
    }
  }
}

/**
 * Rate limiting middleware factory.
 * @param {Object} options - Options
 * @param {number} options.windowMs - Window size in milliseconds
 * @param {number} options.max - Max requests per window
 * @param {string} options.message - Error message
 * @returns {Function} Express middleware function
 */
function rateLimit({ windowMs = 900000, max = 100, message = 'Too many requests, please try again later' }) {
  return (req, res, next) => {
    const ip = req.ip || req.connection.remoteAddress || 'unknown';
    const now = Date.now();
    const map = getRateLimitMap(windowMs);

    cleanup(map, now);

    const entry = map.get(ip) || { count: 0, resetTime: now + windowMs };

    if (now > entry.resetTime) {
      entry.count = 1;
      entry.resetTime = now + windowMs;
    } else {
      entry.count += 1;
    }

    map.set(ip, entry);

    if (entry.count > max) {
      res.set('Retry-After', Math.ceil((entry.resetTime - now) / 1000));
      return res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message,
        },
      });
    }

    res.set('X-RateLimit-Limit', max);
    res.set('X-RateLimit-Remaining', Math.max(0, max - entry.count));
    res.set('X-RateLimit-Reset', Math.ceil(entry.resetTime / 1000));

    next();
  };
}

/**
 * Strict rate limiter for auth endpoints (login, register).
 * 5 requests per 15 minutes per IP.
 */
const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many authentication attempts, please try again later',
});

module.exports = {
  rateLimit,
  authRateLimit,
};
