/**
 * Unit tests for user model createUser with optional transaction client.
 *
 * Verifies that when a client is supplied, client.query is invoked with
 * the correct `this` binding (method call), and when no client is supplied,
 * the pool-level query() helper is used.
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  pool: { end: jest.fn() },
}), { virtual: true });

const { createUser } = require('../../src/models/user');
const db = require('../../src/config/db');

const TEST_EMAIL = 'test@example.com';
const TEST_PASSWORD_HASH = '$2b$12$hashedpassword';
const TEST_FIRST_NAME = 'Test';
const TEST_LAST_NAME = 'User';

const MOCK_USER_ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  email: TEST_EMAIL,
  first_name: TEST_FIRST_NAME,
  last_name: TEST_LAST_NAME,
  email_verified: false,
  created_at: new Date(),
};

beforeEach(() => {
  jest.clearAllMocks();
  db.query.mockResolvedValue({ rows: [MOCK_USER_ROW], rowCount: 1 });
});

describe('createUser without transaction client (default pool)', () => {
  it('calls pool query() and returns the created user row', async () => {
    const result = await createUser(TEST_EMAIL, TEST_PASSWORD_HASH, TEST_FIRST_NAME, TEST_LAST_NAME);

    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO users'),
      [TEST_EMAIL, TEST_PASSWORD_HASH, TEST_FIRST_NAME, TEST_LAST_NAME]
    );
    expect(result).toEqual(MOCK_USER_ROW);
  });
});

describe('createUser with explicit transaction client', () => {
  it('calls client.query() (bound method) and returns the created user row', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [MOCK_USER_ROW], rowCount: 1 }),
    };

    const result = await createUser(TEST_EMAIL, TEST_PASSWORD_HASH, TEST_FIRST_NAME, TEST_LAST_NAME, client);

    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO users'),
      [TEST_EMAIL, TEST_PASSWORD_HASH, TEST_FIRST_NAME, TEST_LAST_NAME]
    );
    expect(db.query).not.toHaveBeenCalled();
    expect(result).toEqual(MOCK_USER_ROW);
  });

  it('throws when client.query rejects', async () => {
    const client = {
      query: jest.fn().mockRejectedValue(new Error('PG::ConnectionBad: connection refused')),
    };

    await expect(
      createUser(TEST_EMAIL, TEST_PASSWORD_HASH, TEST_FIRST_NAME, TEST_LAST_NAME, client)
    ).rejects.toThrow('PG::ConnectionBad: connection refused');

    expect(client.query).toHaveBeenCalledTimes(1);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('createUser parameter binding', () => {
  it('passes parameters in correct order without client', async () => {
    await createUser('a@b.c', 'hash', 'First', 'Last', undefined);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('VALUES ($1, $2, $3, $4)'),
      ['a@b.c', 'hash', 'First', 'Last']
    );
  });

  it('passes parameters in correct order with client', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [MOCK_USER_ROW], rowCount: 1 }) };

    await createUser('a@b.c', 'hash', 'First', 'Last', client);

    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('VALUES ($1, $2, $3, $4)'),
      ['a@b.c', 'hash', 'First', 'Last']
    );
  });
});
