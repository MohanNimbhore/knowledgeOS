/**
 * Document ingestion producer.
 * Enqueues ingestion jobs to BullMQ with deterministic job IDs
 * to prevent duplicate ingestion for the same document.
 */

const { createIngestionQueue } = require('../lib/queue');
const { logger } = require('../lib/logger');

/**
 * Enqueue a document ingestion job.
 * Uses a deterministic job ID (`ingest-{documentId}`) so that
 * re-enqueuing the same document does not create duplicate jobs.
 *
 * If Redis/BullMQ is unavailable, throws an error so the caller
 * does not falsely report that the document was queued.
 *
 * @param {string} documentId - Document UUID
 * @param {Object} [data] - Additional job data
 * @returns {Promise<Object>} BullMQ job object
 */
async function enqueueIngestionJob(documentId, data = {}) {
  const queue = await createIngestionQueue();

  const jobId = `ingest-${documentId}`;

  try {
    const job = await queue.add(
      'ingest-document',
      {
        documentId,
        ...data,
      },
      {
        jobId,
        attempts: parseInt(process.env.BULLMQ_DEFAULT_ATTEMPTS || '3', 10),
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      }
    );

    logger.info('Ingestion job enqueued', {
      documentId,
      jobId,
      queue: 'document-ingestion',
    });

    return job;
  } catch (err) {
    logger.error('Failed to enqueue ingestion job', {
      documentId,
      jobId,
      error: err.message,
    });
    throw new Error(`Failed to enqueue ingestion job: ${err.message}`);
  } finally {
    // Always close the queue connection to avoid connection leaks
    try {
      await queue.close();
    } catch (_closeErr) {
      // Ignore close errors
    }
  }
}

module.exports = {
  enqueueIngestionJob,
};
