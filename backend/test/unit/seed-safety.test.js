const {
  OWNER_EMAIL,
  SeedSafetyError,
  assertSafeSeedTarget,
  parseDatabaseName,
  parseSeedTarget,
  resolveSaltRounds,
  seedDatabase,
} = require('../../scripts/seed');

const VALID_URL = 'postgresql://postgres:postgres@localhost:5432/knowledgeos_test';

function validTarget(overrides = {}) {
  return {
    targetUrl: VALID_URL,
    target: 'test',
    nodeEnv: 'test',
    confirmDatabase: 'knowledgeos_test',
    ...overrides,
  };
}

describe('parseDatabaseName', () => {
  it('extracts database names from postgres and postgresql URLs', () => {
    expect(parseDatabaseName('postgresql://user:pass@localhost:5432/knowledgeos_test')).toBe(
      'knowledgeos_test'
    );
    expect(parseDatabaseName('postgres://user:pass@localhost:5432/knowledgeos_test')).toBe(
      'knowledgeos_test'
    );
  });

  it('decodes percent-encoded database names', () => {
    expect(parseDatabaseName('postgresql://localhost:5432/knowledge%5Ftest')).toBe(
      'knowledge_test'
    );
  });

  it('rejects invalid, non-PostgreSQL, and nameless URLs', () => {
    expect(() => parseDatabaseName('not-a-url')).toThrow(SeedSafetyError);
    expect(() => parseDatabaseName('mysql://localhost:3306/knowledgeos')).toThrow(
      /PostgreSQL connection string/
    );
    expect(() => parseDatabaseName('postgresql://localhost:5432/')).toThrow(
      /include a database name/
    );
  });
});

describe('parseSeedTarget', () => {
  it('parses loopback targets, including IPv6 and explicit default ports', () => {
    expect(
      parseSeedTarget('postgresql://postgres:postgres@[::1]:5432/knowledgeos_test')
    ).toMatchObject({
      databaseName: 'knowledgeos_test',
      host: '::1',
      port: 5432,
      user: 'postgres',
      password: 'postgres',
    });
    expect(parseSeedTarget('postgresql://localhost:5432/knowledgeos_test')).toMatchObject({
      databaseName: 'knowledgeos_test',
      host: 'localhost',
      port: 5432,
      ssl: undefined,
    });
  });

  it('rejects non-loopback hosts unless they are explicitly allowlisted', () => {
    expect(() =>
      parseSeedTarget('postgresql://prod.example.com:5432/knowledgeos_test')
    ).toThrow(/Refusing to seed host/);
    expect(() =>
      parseSeedTarget('postgresql://localhost.evil:5432/knowledgeos_test')
    ).toThrow(/Refusing to seed host/);
  });

  it('honors an exact remote allowlist and rejects lookalikes', () => {
    const original = process.env.SEED_ALLOWED_HOSTS;
    process.env.SEED_ALLOWED_HOSTS = 'db.example.com';

    try {
      expect(
        parseSeedTarget('postgresql://db.example.com:5432/knowledgeos_test').host
      ).toBe('db.example.com');
      expect(() =>
        parseSeedTarget('postgresql://db.example.com.evil:5432/knowledgeos_test')
      ).toThrow(/Refusing to seed host/);
      expect(parseSeedTarget('postgresql://db.example.com:5433/knowledgeos_test').port).toBe(5433);
    } finally {
      if (original === undefined) delete process.env.SEED_ALLOWED_HOSTS;
      else process.env.SEED_ALLOWED_HOSTS = original;
    }
  });

  it('rejects connection parameters hidden in the query string', () => {
    for (const key of ['host', 'port', 'user', 'password', 'database', 'dbname']) {
      expect(() =>
        parseSeedTarget(`postgresql://localhost:5432/knowledgeos_test?${key}=evil`)
      ).toThrow(new RegExp(`query parameter "${key}"`));
    }
  });

  it('rejects duplicate sslmode values and unsupported modes', () => {
    expect(() =>
      parseSeedTarget(
        'postgresql://localhost:5432/knowledgeos_test?sslmode=require&sslmode=disable'
      )
    ).toThrow(/duplicate query parameter "sslmode"/);
    expect(() =>
      parseSeedTarget('postgresql://localhost:5432/knowledgeos_test?sslmode=allow')
    ).toThrow(/Unsupported SEED_DATABASE_URL sslmode/);
  });

  it('maps supported ssl modes to discrete pool settings', () => {
    expect(
      parseSeedTarget('postgresql://localhost:5432/knowledgeos_test?sslmode=disable').ssl
    ).toBe(false);
    expect(
      parseSeedTarget('postgresql://localhost:5432/knowledgeos_test?sslmode=require').ssl
    ).toBe(true);
    expect(
      parseSeedTarget('postgresql://localhost:5432/knowledgeos_test?sslmode=verify-full').ssl
    ).toBe(true);
  });

  it('rejects fragments, empty hosts, encoded slashes, and malformed percent escapes', () => {
    expect(() =>
      parseSeedTarget('postgresql://localhost:5432/knowledgeos_test#fragment')
    ).toThrow(/fragment/);
    expect(() => parseSeedTarget('postgresql:///knowledgeos_test')).toThrow(
      /must include a host/
    );
    expect(() =>
      parseSeedTarget('postgresql://localhost:5432/knowledgeos%2Ftest')
    ).toThrow(/encoded slash/);
    expect(() =>
      parseSeedTarget('postgresql://localhost:5432/knowledgeos%zz_test')
    ).toThrow(/malformed percent/);
  });

  it('uses PGPORT only when the URL omits a port, and rejects empty hosts even with PGHOST', () => {
    const originalPgPort = process.env.PGPORT;
    const originalPgHost = process.env.PGHOST;
    process.env.PGPORT = '5433';

    try {
      expect(parseSeedTarget('postgresql://localhost/knowledgeos_test').port).toBe(5433);
      expect(parseSeedTarget('postgresql://localhost:5432/knowledgeos_test').port).toBe(5432);

      process.env.PGHOST = 'prod.example.com';
      expect(() => parseSeedTarget('postgresql:///knowledgeos_test')).toThrow(
        /must include a host/
      );
    } finally {
      if (originalPgPort === undefined) delete process.env.PGPORT;
      else process.env.PGPORT = originalPgPort;

      if (originalPgHost === undefined) delete process.env.PGHOST;
      else process.env.PGHOST = originalPgHost;
    }
  });
});

describe('assertSafeSeedTarget', () => {
  it('accepts an explicit isolated test target with a matching confirmation', () => {
    expect(assertSafeSeedTarget(validTarget())).toEqual({
      databaseName: 'knowledgeos_test',
      host: 'localhost',
      port: 5432,
      user: 'postgres',
      password: 'postgres',
      ssl: undefined,
      target: 'test',
      nodeEnv: 'test',
    });
  });

  it('requires an explicit SEED_TARGET and NODE_ENV', () => {
    expect(() => assertSafeSeedTarget(validTarget({ target: undefined }))).toThrow(/SEED_TARGET/);
    expect(() => assertSafeSeedTarget(validTarget({ nodeEnv: undefined }))).toThrow(/NODE_ENV/);
    expect(() => assertSafeSeedTarget(validTarget({ target: 'staging' }))).toThrow(/SEED_TARGET/);
  });

  it('requires SEED_TARGET to match NODE_ENV', () => {
    expect(() =>
      assertSafeSeedTarget(validTarget({ target: 'development', nodeEnv: 'test' }))
    ).toThrow(/must match NODE_ENV/);
  });

  it('refuses to fall back to DATABASE_URL when no target URL is supplied', () => {
    expect(() => assertSafeSeedTarget(validTarget({ targetUrl: undefined }))).toThrow(
      /SEED_DATABASE_URL is required/
    );
  });

  it('refuses protected and production-like database names', () => {
    for (const databaseName of ['knowledgeos', 'postgres', 'template0', 'template1']) {
      expect(() =>
        assertSafeSeedTarget(
          validTarget({
            targetUrl: `postgresql://localhost:5432/${databaseName}`,
            confirmDatabase: databaseName,
          })
        )
      ).toThrow(/protected database/);
    }

    expect(() =>
      assertSafeSeedTarget(
        validTarget({
          targetUrl: 'postgresql://localhost:5432/knowledgeos_production',
          confirmDatabase: 'knowledgeos_production',
        })
      )
    ).toThrow(/production-like/);
  });

  it('rejects production hosts even when the database name is safe', () => {
    expect(() =>
      assertSafeSeedTarget(
        validTarget({
          targetUrl: 'postgresql://prod.example.com:5432/knowledgeos_test',
          confirmDatabase: 'knowledgeos_test',
        })
      )
    ).toThrow(/Refusing to seed host/);
  });

  it('rejects query-string host overrides that would change the effective connection', () => {
    expect(() =>
      assertSafeSeedTarget(
        validTarget({
          targetUrl: 'postgresql://localhost:5432/knowledgeos_test?host=prod.example.com',
          confirmDatabase: 'knowledgeos_test',
        })
      )
    ).toThrow(/query parameter "host"/);
  });

  it('requires SEED_CONFIRM_DATABASE to match the target database exactly', () => {
    expect(() =>
      assertSafeSeedTarget(validTarget({ confirmDatabase: 'knowledgeos_test_old' }))
    ).toThrow(/must exactly match/);
  });
});

describe('resolveSaltRounds', () => {
  it('defaults to 12 when unset or empty', () => {
    expect(resolveSaltRounds(undefined)).toBe(12);
    expect(resolveSaltRounds('')).toBe(12);
  });

  it('accepts integers from 4 through 15', () => {
    for (const rounds of [4, 12, 15]) {
      expect(resolveSaltRounds(String(rounds))).toBe(rounds);
    }
  });

  it('rejects values outside 4-15 or non-integers', () => {
    for (const value of [3, 16, 1.5, 'abc']) {
      expect(() => resolveSaltRounds(value)).toThrow(/BCRYPT_SALT_ROUNDS/);
    }
  });
});

describe('seedDatabase validation', () => {
  it('does not fall back to DATABASE_URL and never creates a pool', async () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = VALID_URL;
    const poolFactory = jest.fn(() => {
      throw new Error('pool should not be created');
    });

    try {
      await expect(
        seedDatabase({
          targetUrl: undefined,
          target: 'test',
          nodeEnv: 'test',
          confirmDatabase: 'knowledgeos_test',
          password: 'password123',
          saltRounds: 4,
          poolFactory,
        })
      ).rejects.toThrow(/SEED_DATABASE_URL is required/);
      expect(poolFactory).not.toHaveBeenCalled();
    } finally {
      if (originalDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
    }
  });

  it('requires a seed password of at least 8 characters before opening a pool', async () => {
    const poolFactory = jest.fn();

    await expect(
      seedDatabase({
        ...validTarget(),
        password: 'short',
        saltRounds: 4,
        poolFactory,
      })
    ).rejects.toThrow(/at least 8/);
    expect(poolFactory).not.toHaveBeenCalled();
  });

  it('rejects invalid bcrypt salt rounds before opening a pool', async () => {
    const poolFactory = jest.fn();

    await expect(
      seedDatabase({
        ...validTarget(),
        password: 'password123',
        saltRounds: 3,
        poolFactory,
      })
    ).rejects.toThrow(/BCRYPT_SALT_ROUNDS/);
    expect(poolFactory).not.toHaveBeenCalled();
  });
});

function createFakePool({
  failAfterBegin = false,
  failOnCommit = false,
  releaseError = null,
  endError = null,
} = {}) {
  const calls = [];
  const client = {
    query: jest.fn(async (sql, params = []) => {
      if (sql === 'BEGIN') {
        calls.push('BEGIN');
        return {};
      }

      if (sql === 'ROLLBACK') {
        calls.push('ROLLBACK');
        return {};
      }

      if (failAfterBegin) {
        throw new Error('injected failure');
      }

      if (sql.includes('information_schema.tables')) {
        return {
          rows: [
            { table_name: 'users' },
            { table_name: 'organizations' },
            { table_name: 'organization_members' },
          ],
        };
      }

      if (sql.includes('information_schema.columns')) {
        return {
          rows: [{ column_name: 'role' }, { column_name: 'status' }, { column_name: 'joined_at' }],
        };
      }

      if (sql.includes('SELECT id FROM users WHERE email')) {
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes('INSERT INTO users')) {
        return {
          rows: [{ id: params[0] === OWNER_EMAIL ? 'owner-id' : 'member-id' }],
          rowCount: 1,
        };
      }

      if (sql.includes('SELECT id, owner_id FROM organizations')) {
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes('INSERT INTO organizations')) {
        return { rows: [{ id: 'org-id', owner_id: params[2] }], rowCount: 1 };
      }

      if (sql.includes('FROM organization_members') && sql.includes('WHERE user_id = $1')) {
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes('INSERT INTO organization_members')) {
        return {
          rows: [{ id: `membership-${params[2]}`, role: params[2], status: 'active' }],
          rowCount: 1,
        };
      }

      if (sql === 'COMMIT') {
        calls.push('COMMIT');
        if (failOnCommit) throw new Error('commit failure');
        return {};
      }

      throw new Error(`Unexpected query: ${sql}`);
    }),
    release: jest.fn(() => {
      calls.push('RELEASE');
      if (releaseError) throw releaseError;
    }),
  };

  const pool = {
    connect: jest.fn(async () => {
      calls.push('CONNECT');
      return client;
    }),
    end: jest.fn(async () => {
      calls.push('END');
      if (endError) throw endError;
    }),
  };

  return { pool, client, calls };
}

describe('seedDatabase pool lifecycle', () => {
  it('rolls back, releases the client, and closes the pool on failure', async () => {
    const { pool, client, calls } = createFakePool({ failAfterBegin: true });

    await expect(
      seedDatabase({
        ...validTarget(),
        password: 'password123',
        saltRounds: 4,
        poolFactory: () => pool,
      })
    ).rejects.toThrow('injected failure');

    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['CONNECT', 'BEGIN', 'ROLLBACK', 'RELEASE', 'END']);
  });

  it('commits, releases the client, and closes the pool on success', async () => {
    const { pool, client, calls } = createFakePool();

    const summary = await seedDatabase({
      ...validTarget(),
      password: 'password123',
      saltRounds: 4,
      poolFactory: () => pool,
    });

    expect(summary).toMatchObject({
      databaseName: 'knowledgeos_test',
      target: 'test',
      users: { created: 2, existing: 0, ownerId: 'owner-id', memberId: 'member-id' },
      organizations: { created: 1, existing: 0, id: 'org-id' },
      memberships: { created: 2, existing: 0 },
    });
    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(client.query).not.toHaveBeenCalledWith('ROLLBACK');
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['CONNECT', 'BEGIN', 'COMMIT', 'RELEASE', 'END']);
  });

  it('passes discrete connection settings to the pool instead of a raw URL', async () => {
    const { pool } = createFakePool();
    let captured;
    const poolFactory = (config) => {
      captured = config;
      return pool;
    };

    await seedDatabase({
      ...validTarget(),
      password: 'password123',
      saltRounds: 4,
      poolFactory,
    });

    expect(captured).toMatchObject({
      host: 'localhost',
      port: 5432,
      database: 'knowledgeos_test',
      user: 'postgres',
      password: 'postgres',
      ssl: undefined,
      max: 1,
    });
    expect(captured.connectionString).toBeUndefined();
  });

  it('still closes the pool when client release fails', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { pool, client, calls } = createFakePool({ releaseError: new Error('release failed') });

    const summary = await seedDatabase({
      ...validTarget(),
      password: 'password123',
      saltRounds: 4,
      poolFactory: () => pool,
    });

    expect(summary).toBeDefined();
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['CONNECT', 'BEGIN', 'COMMIT', 'RELEASE', 'END']);

    consoleErrorSpy.mockRestore();
  });

  it('preserves the original failure when closing the pool also fails', async () => {
    const { pool, client, calls } = createFakePool({
      failAfterBegin: true,
      endError: new Error('close failed'),
    });

    await expect(
      seedDatabase({
        ...validTarget(),
        password: 'password123',
        saltRounds: 4,
        poolFactory: () => pool,
      })
    ).rejects.toThrow('injected failure');

    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['CONNECT', 'BEGIN', 'ROLLBACK', 'RELEASE', 'END']);
  });

  it('does not report success when COMMIT fails', async () => {
    const { pool, client } = createFakePool({ failOnCommit: true });

    await expect(
      seedDatabase({
        ...validTarget(),
        password: 'password123',
        saltRounds: 4,
        poolFactory: () => pool,
      })
    ).rejects.toThrow('commit failure');

    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(pool.end).toHaveBeenCalledTimes(1);
  });
});