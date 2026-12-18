/**
 * Organization controllers.
 */

const {
  createOrganization,
  getUserOrganizations,
  addMember,
  getMembers,
  findOrganizationById,
  isMember,
} = require('../models/organization');

/**
 * POST /api/organizations
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function createOrganizationController(req, res, next) {
  try {
    const { name, slug } = req.body;
    const userId = req.user.id;

    const organization = await createOrganization(name, slug, userId);

    // Add creator as owner member
    await addMember(organization.id, userId, 'owner');

    res.status(201).json({
      data: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        role: 'owner',
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/organizations
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function listOrganizationsController(req, res, next) {
  try {
    const userId = req.user.id;
    const organizations = await getUserOrganizations(userId);

    res.status(200).json({
      data: organizations.map((org) => ({
        id: org.id,
        name: org.name,
        slug: org.slug,
        role: org.role,
      })),
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/organizations/:id/switch
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function switchOrganizationController(req, res, next) {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const isOrgMember = await isMember(userId, id);
    if (!isOrgMember) {
      return res.status(403).json({
        error: { code: 'NOT_MEMBER', message: 'Not a member of this organization' },
      });
    }

    const organization = await findOrganizationById(id);
    if (!organization) {
      return res.status(404).json({
        error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Organization not found' },
      });
    }

    const role = await (async () => {
      const { getUserRole } = require('../models/organization');
      return getUserRole(userId, id);
    })();

    res.status(200).json({
      data: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        role,
      },
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/organizations/:id/members
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Express next function
 */
async function getMembersController(req, res, next) {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const isOrgMember = await isMember(userId, id);
    if (!isOrgMember) {
      return res.status(403).json({
        error: { code: 'NOT_MEMBER', message: 'Not a member of this organization' },
      });
    }

    const members = await getMembers(id);

    res.status(200).json({
      data: members.map((member) => ({
        id: member.id,
        userId: member.user_id,
        email: member.email,
        firstName: member.first_name,
        lastName: member.last_name,
        role: member.role,
      })),
      meta: { requestId: req.requestId },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createOrganizationController,
  listOrganizationsController,
  switchOrganizationController,
  getMembersController,
};
