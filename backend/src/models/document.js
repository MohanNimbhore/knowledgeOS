/**
 * Document data access layer.
 * All queries are organization-scoped for multi-tenant isolation.
 */

const { query, getClient } = require('../config/db');
const { AppError } = require('../middleware/errorHandler');

/**
 * Create a new document record.
 * @param {Object} data - Document data
 * @param {string} [data.id] - Optional client-generated document UUID
 * @param {string} data.organizationId - Organization UUID
 * @param {string} data.ownerId - Owner user UUID
 * @param {string} data.title - Document title
 * @param {string} data.s3Key - S3 object key
 * @param {string} data.s3Bucket - S3 bucket name
 * @param {string} data.fileName - Original file name
 * @param {number} data.fileSize - File size in bytes
 * @param {string} data.mimeType - MIME type
 * @param {string} [data.category] - Document category
 * @param {string} [data.description] - Document description
 * @returns {Promise<Object>} Created document record
 */
async function createDocument(data) {
  const hasId = data.id !== undefined && data.id !== null;
  const columns = [
    ...(hasId ? ['id'] : []),
    'organization_id',
    'owner_id',
    'title',
    's3_key',
    's3_bucket',
    'file_name',
    'file_size',
    'mime_type',
    'category',
    'description',
    'status',
  ];
  const values = [
    ...(hasId ? [data.id] : []),
    data.organizationId,
    data.ownerId,
    data.title,
    data.s3Key,
    data.s3Bucket,
    data.fileName,
    data.fileSize,
    data.mimeType,
    data.category || null,
    data.description || null,
  ];
  const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
  const sql = `
    INSERT INTO documents (${columns.join(', ')})
    VALUES (${placeholders}, 'uploading')
    RETURNING id, organization_id, owner_id, title, s3_key, s3_bucket,
              file_name, file_size, mime_type, status, category,
              description, chunk_count, created_at, updated_at
  `;
  const res = await query(sql, values);
  return res.rows[0];
}

/**
 * Get a document by ID with organization-scoped access check.
 * @param {string} id - Document UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<Object|null>} Document record or null
 */
async function getDocumentById(id, organizationId) {
  const sql = `
    SELECT id, organization_id, owner_id, title, description, s3_key, s3_bucket,
           file_name, file_size, mime_type, status, category, metadata,
           chunk_count, created_at, updated_at
    FROM documents
    WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL
  `;
  const res = await query(sql, [id, organizationId]);
  return res.rows[0] || null;
}

/**
 * Internal-only document lookup by ID with organization-scoped access check.
 * Used exclusively by internal-service endpoints after the shared-token
 * middleware has authenticated the request. Operations are still scoped to
 * the document's stored organization/owner.
 * @param {string} id - Document UUID
 * @param {string} organizationId - Organization UUID (required for tenant isolation)
 * @returns {Promise<Object|null>} Document record or null
 */
async function getDocumentByIdAnyOrganization(id, organizationId) {
  const sql = `
    SELECT id, organization_id, owner_id, title, description, s3_key, s3_bucket,
           file_name, file_size, mime_type, status, category, metadata,
           chunk_count, created_at, updated_at
    FROM documents
    WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL
  `;
  const res = await query(sql, [id, organizationId]);
  return res.rows[0] || null;
}

/**
 * List documents for an organization with optional filters.
 * @param {Object} params - Query parameters
 * @param {string} params.organizationId - Organization UUID
 * @param {string} [params.status] - Filter by processing status
 * @param {string} [params.category] - Filter by category
 * @param {number} params.limit - Max results
 * @param {string} [params.cursor] - Pagination cursor (document ID)
 * @returns {Promise<Object>} { documents, hasMore, nextCursor }
 */
async function listDocuments({ organizationId, status, category, limit, cursor }) {
  let sql = `
    SELECT id, organization_id, owner_id, title, description, file_name,
           file_size, mime_type, status, category, metadata, chunk_count,
           created_at, updated_at
    FROM documents
    WHERE organization_id = $1 AND deleted_at IS NULL
  `;
  const params = [organizationId];
  let paramIndex = 2;

  if (status) {
    sql += ` AND status = $${paramIndex}`;
    params.push(status);
    paramIndex++;
  }

  if (category) {
    sql += ` AND category = $${paramIndex}`;
    params.push(category);
    paramIndex++;
  }

  if (cursor) {
    sql += ` AND id < $${paramIndex}`;
    params.push(cursor);
    paramIndex++;
  }

  sql += ` ORDER BY created_at DESC LIMIT $${paramIndex}`;
  params.push(limit + 1); // Fetch one extra to detect hasMore

  const res = await query(sql, params);
  const rows = res.rows;
  const hasMore = rows.length > limit;
  const documents = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? documents[documents.length - 1].id : null;

  return { documents, hasMore, nextCursor };
}

/**
 * Update document metadata with ownership enforcement.
 * Members can only update their own documents; owners and admins can update any document in the org.
 * @param {string} id - Document UUID
 * @param {string} organizationId - Organization UUID
 * @param {Object} updates - Fields to update
 * @param {string} [userId] - User UUID (required for ownership check)
 * @param {string} [userRole] - User role (owner, admin, member)
 * @returns {Promise<Object|null>} Updated document or null
 */
async function updateDocument(id, organizationId, updates, userId, userRole) {
  // Build ownership clause for non-owner/admin users
  let ownershipClause = '';
  const values = [id, organizationId];
  let paramIndex = 3;

  if (userRole !== 'owner' && userRole !== 'admin') {
    if (!userId) {
      return null; // Cannot enforce ownership without user ID
    }
    ownershipClause = `AND owner_id = $${paramIndex}`;
    values.push(userId);
    paramIndex++;
  }

  const fields = [];
  const allowedFields = ['title', 'description', 'category', 'metadata', 'status', 'chunk_count'];

  for (const [key, value] of Object.entries(updates)) {
    if (allowedFields.includes(key)) {
      fields.push(`${key} = $${paramIndex}`);
      values.push(value);
      paramIndex++;
    }
  }

  if (fields.length === 0) return null;

  fields.push('updated_at = now()');

  const sql = `
    UPDATE documents
    SET ${fields.join(', ')}
    WHERE id = $1 AND organization_id = $2 ${ownershipClause} AND deleted_at IS NULL
    RETURNING id, title, description, category, status, chunk_count, updated_at
  `;

  const res = await query(sql, values);
  return res.rows[0] || null;
}

/**
 * Soft-delete a document with ownership enforcement and remove its chunks.
 * Members can only delete their own documents; owners and admins can delete any document in the org.
 * The document soft delete and chunk deletion run in one transaction so related
 * rows cannot be left behind if either statement fails.
 * @param {string} id - Document UUID
 * @param {string} organizationId - Organization UUID
 * @param {string} [userId] - User UUID (required for ownership check)
 * @param {string} [userRole] - User role (owner, admin, member)
 * @returns {Promise<boolean>} True if deleted
 */
async function deleteDocument(id, organizationId, userId, userRole) {
  let ownershipClause = '';
  const values = [id, organizationId];
  let paramIndex = 3;

  if (userRole !== 'owner' && userRole !== 'admin') {
    if (!userId) {
      return false; // Cannot enforce ownership without user ID
    }
    ownershipClause = `AND owner_id = $${paramIndex}`;
    values.push(userId);
    paramIndex++;
  }

  const client = await getClient();

  try {
    await client.query('BEGIN');

    const res = await client.query(
      `
        UPDATE documents
        SET deleted_at = now(), updated_at = now()
        WHERE id = $1 AND organization_id = $2 ${ownershipClause} AND deleted_at IS NULL
        RETURNING id
      `,
      values
    );

    if (res.rowCount === 0) {
      await client.query('ROLLBACK');
      return false;
    }

    await client.query(
      'DELETE FROM document_chunks WHERE document_id = $1 AND organization_id = $2',
      [id, organizationId]
    );

    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Valid status transitions for the document processing lifecycle
const VALID_TRANSITIONS = {
  uploading: ['processing'],
  processing: ['indexed', 'error'],
  indexed: [], // Terminal state; can only go to error via reprocessing
  error: ['uploading', 'processing'], // Reprocessing or retry
};

/**
 * Validate that a status transition is allowed.
 * @param {string} currentStatus - Current document status
 * @param {string} newStatus - Proposed new status
 * @returns {boolean} True if the transition is valid
 */
function validateStatusTransition(currentStatus, newStatus) {
  if (currentStatus === newStatus) {
    return true; // Same status is allowed (idempotent)
  }
  const allowed = VALID_TRANSITIONS[currentStatus];
  if (!allowed) {
    return false;
  }
  return allowed.includes(newStatus);
}

/**
 * Get valid next statuses for a given current status.
 * @param {string} currentStatus - Current document status
 * @returns {string[]} Array of valid next statuses
 */
function getValidNextStatuses(currentStatus) {
  return VALID_TRANSITIONS[currentStatus] || [];
}

/**
 * Transition document processing status with validation.
 * Rejects invalid state transitions.
 * @param {string} id - Document UUID
 * @param {string} organizationId - Organization UUID
 * @param {string} status - New status (uploading, processing, indexed, error)
 * @param {number} [chunkCount] - Chunk count for indexed status
 * @param {string} [currentStatus] - Known current status (for validation)
 * @returns {Promise<Object|null>} Updated document or null
 * @throws {AppError} If the transition is invalid
 */
async function updateStatus(id, organizationId, status, chunkCount, currentStatus) {
  // If we know the current status, validate the transition
  if (currentStatus !== undefined) {
    if (!validateStatusTransition(currentStatus, status)) {
      throw new AppError(
        `Invalid status transition from '${currentStatus}' to '${status}'`,
        400,
        'INVALID_STATUS_TRANSITION'
      );
    }
  }

  const updates = { status };
  if (chunkCount !== undefined) updates.chunk_count = chunkCount;
  return updateDocument(id, organizationId, updates);
}

module.exports = {
  createDocument,
  getDocumentById,
  getDocumentByIdAnyOrganization,
  listDocuments,
  updateDocument,
  deleteDocument,
  updateStatus,
  validateStatusTransition,
  getValidNextStatuses,
};
