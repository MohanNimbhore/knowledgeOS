/**
 * M-07: Email Verification tests
 * Verifies email verification token creation, validation, and usage
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
}));

const { query } = require('../../src/config/db');
const {
  createEmailVerificationToken,
  findEmailVerificationToken,
  markEmailVerificationTokenUsed,
} = require('../../src/models/emailVerification');

describe('M-07: Email verification', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createEmailVerificationToken', () => {
    it('invalidates existing unused tokens for the user', async () => {
      query.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE existing tokens
      query.mockResolvedValueOnce({ rows: [{ id: 'token-1', user_id: 'user-1', token: 'new-token', expires_at: new Date(), created_at: new Date() }] }); // INSERT new token

      await createEmailVerificationToken('user-1', new Date());

      const updateSql = query.mock.calls[0][0];
      expect(updateSql).toContain("SET used_at = now()");
      expect(updateSql).toContain("used_at IS NULL");
    });

    it('returns created token record', async () => {
      const expiresAt = new Date(Date.now() + 86400000);
      query.mockResolvedValueOnce({ rowCount: 0 });
      query.mockResolvedValueOnce({
        rows: [{ id: 'token-1', user_id: 'user-1', token: 'abc123', expires_at: expiresAt, created_at: new Date() }],
      });

      const result = await createEmailVerificationToken('user-1', expiresAt);
      expect(result.token).toBeDefined();
      expect(result.user_id).toBe('user-1');
    });
  });

  describe('findEmailVerificationToken', () => {
    it('finds unused, non-expired token', async () => {
      const tokenRecord = {
        id: 'token-1',
        user_id: 'user-1',
        token: 'valid-token',
        expires_at: new Date(Date.now() + 86400000),
        used_at: null,
        created_at: new Date(),
      };
      query.mockResolvedValue({ rows: [tokenRecord] });

      const result = await findEmailVerificationToken('valid-token');
      expect(result).toEqual(tokenRecord);
    });

    it('returns null for used token', async () => {
      query.mockResolvedValue({ rows: [] });

      const result = await findEmailVerificationToken('used-token');
      expect(result).toBeNull();
    });

    it('returns null for expired token', async () => {
      query.mockResolvedValue({ rows: [] });

      const result = await findEmailVerificationToken('expired-token');
      expect(result).toBeNull();
    });
  });

  describe('markEmailVerificationTokenUsed', () => {
    it('marks token as used', async () => {
      query.mockResolvedValue({ rowCount: 1 });

      await markEmailVerificationTokenUsed('token-1');

      const sql = query.mock.calls[0][0];
      expect(sql).toContain("SET used_at = now()");
      const params = query.mock.calls[0][1];
      expect(params).toEqual(['token-1']);
    });
  });
});
