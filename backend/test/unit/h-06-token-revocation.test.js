/**
 * H-06: Access token revocation unit tests.
 * Tests jti claim generation, revocation store, revocation check.
 */

jest.mock('../../src/config/env', () => ({
  env: {
    REDIS_URL: undefined,
    JWT_ACCESS_SECRET: 'test-secret',
    JWT_ACCESS_TTL: '15m',
    JWT_REFRESH_TTL: '7d',
  },
}));

jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockRejectedValue(new Error('Redis unavailable')),
  }));
});

const jwt = require('jsonwebtoken');
const {
  generateAccessToken,
  revokeAccessToken,
  isAccessTokenRevoked,
} = require('../../src/services/tokenService');

describe('H-06: access token revocation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('generates access token with jti claim', () => {
    const token = generateAccessToken({
      id: 'user-1',
      email: 'test@example.com',
      organizationId: 'org-1',
      role: 'owner',
      orgName: 'Test Org',
      orgSlug: 'test-org',
    });

    const decoded = jwt.verify(token, 'test-secret');
    expect(decoded.jti).toBeDefined();
    expect(typeof decoded.jti).toBe('string');
    expect(decoded.sub).toBe('user-1');
    expect(decoded.email).toBe('test@example.com');
    expect(decoded.orgId).toBe('org-1');
    expect(decoded.role).toBe('owner');
  });

  it('generates unique jti for each token', () => {
    const token1 = generateAccessToken({ id: 'user-1', email: 'test@example.com' });
    const token2 = generateAccessToken({ id: 'user-1', email: 'test@example.com' });

    const decoded1 = jwt.verify(token1, 'test-secret');
    const decoded2 = jwt.verify(token2, 'test-secret');

    expect(decoded1.jti).not.toBe(decoded2.jti);
  });

  it('revokeAccessToken marks a token as revoked', async () => {
    await revokeAccessToken('test-jti-1', 900000);

    const revoked = await isAccessTokenRevoked('test-jti-1');
    expect(revoked).toBe(true);
  });

  it('isAccessTokenRevoked returns false for non-revoked token', async () => {
    const revoked = await isAccessTokenRevoked('non-existent-jti');
    expect(revoked).toBe(false);
  });

  it('isAccessTokenRevoked returns false for null/undefined jti', async () => {
    expect(await isAccessTokenRevoked(null)).toBe(false);
    expect(await isAccessTokenRevoked(undefined)).toBe(false);
    expect(await isAccessTokenRevoked('')).toBe(false);
  });

  it('revoked token can be verified by JWT but flagged as revoked', async () => {
    const token = generateAccessToken({ id: 'user-1', email: 'test@example.com' });
    const decoded = jwt.verify(token, 'test-secret');

    await revokeAccessToken(decoded.jti, 900000);

    const revoked = await isAccessTokenRevoked(decoded.jti);
    expect(revoked).toBe(true);
  });
});
