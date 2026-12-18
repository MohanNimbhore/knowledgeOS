/**
 * Redis connection for BullMQ and refresh token storage.
 * Uses ioredis for Redis client.
 */

const { env } = require('../config/env');
const Redis = require('ioredis');

/**
 * Create a Redis client connection.
 * @param {Object} [options] - Additional Redis options
 * @returns {import('ioredis')} Redis client instance
 */
function createRedisClient(options = {}) {
  const redisUrl = new URL(env.REDIS_URL);

  const config = {
    host: redisUrl.hostname,
    port: parseInt(redisUrl.port || '6379', 10),
    ...(redisUrl.password ? { password: redisUrl.password } : {}),
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => {
      const delay = Math.min(times * 50, 2000);
      return delay;
    },
    ...options,
  };

  const client = new Redis(config);

  client.on('connect', () => {
    // eslint-disable-next-line no-console
    console.log('[Redis] Connected');
  });

  client.on('error', (err) => {
    // eslint-disable-next-line no-console
    console.error('[Redis] Error:', err.message);
  });

  client.on('close', () => {
    // eslint-disable-next-line no-console
    console.log('[Redis] Connection closed');
  });

  return client;
}

/**
 * Create and connect a Redis client.
 * @param {Object} [options] - Additional Redis options
 * @returns {Promise<import('ioredis')>} Connected Redis client
 */
async function connectRedis(options = {}) {
  const client = createRedisClient(options);
  await client.connect();
  return client;
}

module.exports = {
  createRedisClient,
  connectRedis,
};
