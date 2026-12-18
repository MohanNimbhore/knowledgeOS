/**
 * BullMQ queue instance for document ingestion.
 * Provides a shared Queue instance for producers and consumers.
 * Configures retry behavior with exponential backoff.
 */

const { Queue } = require('bullmq');
const { env } = require('../config/env');
const { connectRedis } = require('./redis');

const QUEUE_NAME = 'document-ingestion';

/**
 * BullMQ queue configuration.
 * Exponential backoff: delay * 2^(attempt-1)
 * With delay=1000ms: attempts happen at ~1s, 2s, 4s, 8s, etc.
 */
const queueConfig = {
  defaultJobOptions: {
    attempts: parseInt(env.BULLMQ_DEFAULT_ATTEMPTS, 10),
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
    removeOnComplete: 100,
    removeOnFail: 50,
  },
};

/**
 * Create and connect the BullMQ ingestion queue.
 * @returns {Promise<import('bullmq').Queue>} Connected BullMQ queue
 */
async function createIngestionQueue() {
  const connection = await connectRedis();
  const queue = new Queue(QUEUE_NAME, {
    connection,
    defaultJobOptions: queueConfig.defaultJobOptions,
  });
  return queue;
}

/**
 * Get the queue name.
 * @returns {string} Queue name
 */
function getQueueName() {
  return QUEUE_NAME;
}

/**
 * Get the default job options for the ingestion queue.
 * @returns {Object} BullMQ job options
 */
function getDefaultJobOptions() {
  return { ...queueConfig.defaultJobOptions };
}

module.exports = {
  createIngestionQueue,
  getQueueName,
  QUEUE_NAME,
  getDefaultJobOptions,
};
