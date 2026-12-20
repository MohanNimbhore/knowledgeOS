/**
 * Organization data access layer.
 */

const { query } = require('../config/db');

/**
 * Create a new organization.
 * @param {string} name - Organization name
 * @param {string} slug - Organization slug
 * @param {string} ownerId - Owner user UUID
 * @returns {Promise<Object>} Created organization record
 */
async function createOrganization(name, slug, ownerId, client) {
  const sql = `
    INSERT INTO organizations (name, slug, owner_id)
    VALUES ($1, $2, $3)
    RETURNING id, name, slug, owner_id, created_at
  `;
  const res = client
    ? await client.query(sql, [name, slug, ownerId])
    : await query(sql, [name, slug, ownerId]);
  return res.rows[0];
}

/**
 * Find an organization by ID.
 * @param {string} id - Organization UUID
 * @returns {Promise<Object|null>} Organization record or null
 */
async function findOrganizationById(id) {
  const sql = `
    SELECT id, name, slug, owner_id, created_at
    FROM organizations
    WHERE id = $1 AND deleted_at IS NULL
  `;
  const res = await query(sql, [id]);
  return res.rows[0] || null;
}

/**
 * Get all organizations a user is a member of.
 * @param {string} userId - User UUID
 * @returns {Promise<Array>} Array of organization records with user's role
 */
async function getUserOrganizations(userId) {
  const sql = `
    SELECT o.id, o.name, o.slug, o.created_at, om.role
    FROM organizations o
    INNER JOIN organization_members om ON om.organization_id = o.id
    WHERE om.user_id = $1 AND o.deleted_at IS NULL
      AND om.status = 'active'
    ORDER BY o.created_at DESC
  `;
  const res = await query(sql, [userId]);
  return res.rows;
}

/**
 * Add a member to an organization.
 * @param {string} organizationId - Organization UUID
 * @param {string} userId - User UUID
 * @param {string} role - Member role (owner, admin, member)
 * @returns {Promise<Object>} Created membership record
 */
async function addMember(organizationId, userId, role, client) {
  const sql = `
    INSERT INTO organization_members (organization_id, user_id, role)
    VALUES ($1, $2, $3)
    RETURNING id, organization_id, user_id, role, created_at
  `;
  const res = client
    ? await client.query(sql, [organizationId, userId, role])
    : await query(sql, [organizationId, userId, role]);
  return res.rows[0];
}

/**
 * Get all members of an organization.
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<Array>} Array of member records with user details
 */
async function getMembers(organizationId) {
  const sql = `
    SELECT om.id, om.user_id, om.role, om.created_at,
           u.email, u.first_name, u.last_name
    FROM organization_members om
    INNER JOIN users u ON u.id = om.user_id
    WHERE om.organization_id = $1 AND u.deleted_at IS NULL
      AND om.status = 'active'
    ORDER BY om.created_at ASC
  `;
  const res = await query(sql, [organizationId]);
  return res.rows;
}

/**
 * Get a user's role in an organization.
 * @param {string} userId - User UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<string|null>} Role string or null
 */
async function getUserRole(userId, organizationId) {
  const sql = `
    SELECT role
    FROM organization_members
    WHERE user_id = $1 AND organization_id = $2
      AND status = 'active'
  `;
  const res = await query(sql, [userId, organizationId]);
  return res.rows[0] ? res.rows[0].role : null;
}

/**
 * Check if a user is a member of an organization.
 * @param {string} userId - User UUID
 * @param {string} organizationId - Organization UUID
 * @returns {Promise<boolean>} True if member
 */
async function isMember(userId, organizationId) {
  const role = await getUserRole(userId, organizationId);
  return role !== null;
}

module.exports = {
  createOrganization,
  findOrganizationById,
  getUserOrganizations,
  addMember,
  getMembers,
  getUserRole,
  isMember,
};
