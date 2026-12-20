/**
 * C-09: Organization selection and switching tests.
 *
 * Verifies:
 * - Login does not silently select orgs[0] when multiple memberships exist
 * - selectOrganization verifies membership via DB lookup
 * - selectOrganization rejects another user's organization
 * - selectOrganization reissues tokens with new org context
 * - Refresh validates current membership and organization context
 * - Removed/inactive membership is rejected
 * - Role enforcement preserved
 */

jest.mock('../../src/services/passwordService', () => ({
  hashPassword: jest.fn(),
  comparePassword: jest.fn(() => true),
}));

jest.mock('../../src/models/organization', () => ({
  getUserRole: jest.fn(),
  getUserOrganizations: jest.fn(),
  isMember: jest.fn(),
}));

jest.mock('../../src/models/user', () => ({
  findUserById: jest.fn(),
  findUserByEmail: jest.fn(),
}));

jest.mock('../../src/services/tokenService', () => ({
  generateAccessToken: jest.fn(() => 'access-token'),
  issueRefreshToken: jest.fn(() => 'refresh-token'),
  revokeToken: jest.fn(),
  verifyRefreshToken: jest.fn(),
}));

const { getUserRole, getUserOrganizations } = require('../../src/models/organization');
const { findUserById, findUserByEmail } = require('../../src/models/user');
const {
  generateAccessToken,
  issueRefreshToken,
  revokeToken,
} = require('../../src/services/tokenService');
const { AppError } = require('../../src/middleware/errorHandler');
const {
  login,
  refresh,
  selectOrganization,
} = require('../../src/services/authService');

const userId = 'user-1';
const orgA = { id: 'org-a', name: 'Org A', slug: 'org-a', role: 'owner' };
const orgB = { id: 'org-b', name: 'Org B', slug: 'org-b', role: 'member' };

beforeEach(() => {
  jest.clearAllMocks();
  findUserById.mockResolvedValue({ id: userId, email: 'test@example.com' });
  findUserByEmail.mockResolvedValue({ id: userId, email: 'test@example.com', password_hash: 'hash' });
});

describe('login organization selection', () => {
  it('selects the single organization when only one membership exists', async () => {
    getUserOrganizations.mockResolvedValue([orgA]);

    const result = await login({ email: 'test@example.com', password: 'password123' });

    expect(result.organization).toMatchObject(orgA);
    expect(result.requiresOrganizationSelection).toBe(false);
    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-a', role: 'owner' })
    );
  });

  it('returns null organization when multiple memberships exist (requires explicit selection)', async () => {
    getUserOrganizations.mockResolvedValue([orgA, orgB]);

    const result = await login({ email: 'test@example.com', password: 'password123' });

    expect(result.organization).toBeNull();
    expect(result.requiresOrganizationSelection).toBe(true);
    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: null, role: null })
    );
  });

  it('returns null organization when zero memberships exist', async () => {
    getUserOrganizations.mockResolvedValue([]);

    const result = await login({ email: 'test@example.com', password: 'password123' });

    expect(result.organization).toBeNull();
    expect(result.requiresOrganizationSelection).toBe(false);
    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: null, role: null })
    );
  });
});

describe('selectOrganization', () => {
  it('issues new tokens with selected organization context', async () => {
    getUserRole.mockResolvedValue('owner');
    getUserOrganizations.mockResolvedValue([orgA]);

    const result = await selectOrganization(userId, 'org-a', 'old-refresh-token');

    expect(getUserRole).toHaveBeenCalledWith(userId, 'org-a');
    expect(revokeToken).toHaveBeenCalledWith('old-refresh-token');
    expect(issueRefreshToken).toHaveBeenCalledWith(userId, 'org-a');
    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-a',
        role: 'owner',
        orgName: 'Org A',
        orgSlug: 'org-a',
      })
    );
    expect(result.organization).toMatchObject(orgA);
    expect(result.accessToken).toBe('access-token');
    expect(result.refreshToken).toBe('refresh-token');
  });

  it('rejects when user is not a member of the organization', async () => {
    getUserRole.mockResolvedValue(null);

    await expect(selectOrganization(userId, 'org-b')).rejects.toThrow(
      new AppError('Not a member of this organization', 403, 'NOT_MEMBER')
    );
    expect(issueRefreshToken).not.toHaveBeenCalled();
  });

  it('rejects when the organization does not exist in the user\'s membership list', async () => {
    getUserRole.mockResolvedValue('viewer');
    getUserOrganizations.mockResolvedValue([orgA]); // org-b not in list

    await expect(selectOrganization(userId, 'org-b')).rejects.toThrow(
      new AppError('Organization not found', 404, 'ORGANIZATION_NOT_FOUND')
    );
  });

  it('does not issue new tokens when membership check fails', async () => {
    getUserRole.mockResolvedValue(null);

    await expect(selectOrganization(userId, 'org-b')).rejects.toThrow();
    expect(generateAccessToken).not.toHaveBeenCalled();
    expect(issueRefreshToken).not.toHaveBeenCalled();
  });
});

describe('refresh organization context', () => {
  it('uses selected_organization_id from refresh token when valid', async () => {
    const { verifyRefreshToken } = require('../../src/services/tokenService');
    verifyRefreshToken.mockResolvedValue({
      user_id: userId,
      selected_organization_id: 'org-b',
    });
    getUserRole.mockResolvedValue('member');
    getUserOrganizations.mockResolvedValue([orgA, orgB]);

    await refresh('refresh-token');

    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-b', role: 'member' })
    );
    expect(issueRefreshToken).toHaveBeenCalledWith(userId, 'org-b');
  });

  it('falls back to single-org auto-selection when selected org membership is inactive', async () => {
    const { verifyRefreshToken } = require('../../src/services/tokenService');
    verifyRefreshToken.mockResolvedValue({
      user_id: userId,
      selected_organization_id: 'org-b',
    });
    // getUserRole returns null (inactive/removed membership)
    getUserRole.mockResolvedValue(null);
    getUserOrganizations.mockResolvedValue([orgA]);

    await refresh('refresh-token');

    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-a', role: 'owner' })
    );
    expect(issueRefreshToken).toHaveBeenCalledWith(userId, 'org-a');
  });

  it('returns null organization when multiple orgs and no valid selected org', async () => {
    const { verifyRefreshToken } = require('../../src/services/tokenService');
    verifyRefreshToken.mockResolvedValue({
      user_id: userId,
      selected_organization_id: null,
    });
    getUserOrganizations.mockResolvedValue([orgA, orgB]);

    await refresh('refresh-token');

    expect(generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: null, role: null })
    );
    expect(issueRefreshToken).toHaveBeenCalledWith(userId, null);
  });
});
