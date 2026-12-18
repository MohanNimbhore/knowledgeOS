/**
 * JSDoc type definitions for shared types.
 */

/**
 * @typedef {Object} PaginationParams
 * @property {string} [cursor]
 * @property {number} limit
 */

/**
 * @typedef {Object} PaginatedResponse
 * @property {Array} data
 * @property {Object} meta
 * @property {string} [meta.cursor]
 * @property {boolean} meta.hasMore
 */

/**
 * @typedef {Object} AuditLogEntry
 * @property {string} action
 * @property {string} resourceType
 * @property {string} [resourceId]
 * @property {Record<string, unknown>} [metadata]
 * @property {string} [userId]
 * @property {string} [organizationId]
 * @property {string} [ipAddress]
 * @property {string} [userAgent]
 */

module.exports = {
  /** @type {PaginationParams} */
  PaginationParams: null,
  /** @type {PaginatedResponse} */
  PaginatedResponse: null,
  /** @type {AuditLogEntry} */
  AuditLogEntry: null,
};
