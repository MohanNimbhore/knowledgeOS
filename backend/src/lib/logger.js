const { env } = require('../config/env');

/**
 * Simple logger for development and production.
 */
const logger = {
  /**
   * @param {string} message - Log message
   * @param {Record<string, unknown>} [meta] - Additional metadata
   */
  info(message, meta) {
    if (env.NODE_ENV === 'development') {
      console.log(
        `[INFO] ${message}`,
        meta ? JSON.stringify(meta) : '',
      );
    }
  },
  /**
   * @param {string} message - Log message
   * @param {Record<string, unknown>} [meta] - Additional metadata
   */
  warn(message, meta) {
    console.warn(
      `[WARN] ${message}`,
      meta ? JSON.stringify(meta) : '',
    );
  },
  /**
   * @param {string} message - Log message
   * @param {Record<string, unknown>} [meta] - Additional metadata
   */
  error(message, meta) {
    console.error(
      `[ERROR] ${message}`,
      meta ? JSON.stringify(meta) : '',
    );
  },
};

module.exports = {
  logger,
};
