/**
 * M-02: Registration Organization Context tests
 * Verifies that registration persists org context in refresh token
 */

jest.mock('../../src/models/emailVerification', () => ({
  createEmailVerificationToken: jest.fn(() => ({ token: 'verify-token-123' })),
}));

jest.mock('../../src/services/emailService', () => ({
  sendVerificationEmail: jest.fn(() => Promise.resolve({ sent: true })),
}));

jest.mock('../../src/models/organization', () => ({
  createOrganization: jest.fn(() => ({ id: 'org-1', name: 'Test Org', slug: 'test-org', owner_id: 'user-1', created_at: new Date() })),
  addMember: jest.fn(() => ({ id: 'membership-1' })),
  getUserRole: jest.fn(() => 'owner'),
  getUserOrganizations: jest.fn(() => []),
}));

jest.mock('../../src/models/user', () => ({
  createUser: jest.fn(() => ({ id: 'user-1', email: 'test@test.com', first_name: 'Test', last_name: 'User', email_verified: false, created_at: new Date() })),
  findUserByEmail: jest.fn(() => null),
  findUserById: jest.fn(() => ({ id: 'user-1', email: 'test@test.com' })),
}));

jest.mock('../../src/services/tokenService', () => ({
  generateAccessToken: jest.fn(() => 'access-token'),
  issueRefreshToken: jest.fn(() => 'refresh-token'),
  verifyRefreshToken: jest.fn(),
  revokeToken: jest.fn(),
}));

jest.mock('../../src/services/passwordService', () => ({
  hashPassword: jest.fn(() => Promise.resolve('hashed-password')),
  comparePassword: jest.fn(() => Promise.resolve(true)),
}));

describe('M-02: Registration organization context', () => {
  const { getUserRole, getUserOrganizations } = require('../../src/models/organization');
  const { createEmailVerificationToken } = require('../../src/models/emailVerification');
  const { issueRefreshToken } = require('../../src/services/tokenService');

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('passes organization ID to issueRefreshToken during registration', async () => {
    const { register } = require('../../src/services/authService');

    await register({
      email: 'test@test.com',
      password: 'Str0ng!Passw0rd',
      firstName: 'Test',
      lastName: 'User',
      organizationName: 'Test Org',
      organizationSlug: 'test-org',
    });

    expect(issueRefreshToken).toHaveBeenCalledWith('user-1', 'org-1');
  });
});
