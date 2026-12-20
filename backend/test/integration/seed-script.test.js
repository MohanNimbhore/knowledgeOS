const { spawnSync } = require('child_process');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');
const {
  MEMBER_EMAIL,
  ORGANIZATION_SLUG,
  OWNER_EMAIL,
  seedDatabase,
} = require('../../scripts/seed');
const { getBaseDatabaseUrl, withSeedDatabase } = require('../helpers/seedTestDatabase');

const backendSeedPath = path.join(__dirname, '..', '..', 'scripts', 'seed.js');
const passwordSentinel = 'CLI Sentinel Password 123!';
const urlSentinel = 'url-sentinel-123';

jest.setTimeout(30000);

const migrationsBefore009 = [
  '001_initial_schema.sql',
  '002_users.sql',
  '003_organizations.sql',
  '004_organization_members.sql',
  '005_refresh_tokens.sql',
  '006_documents.sql',
  '007_document_chunks.sql',
  '008_conversations_messages.sql',
];

async function query(databaseUrl, sql, params) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    return await client.query(sql, params);
  } finally {
    await client.end();
  }
}

const baseUrl = getBaseDatabaseUrl();
const seedSuite = baseUrl ? describe : describe.skip;

seedSuite('seed script', () => {
  it('seeds an owner and member with active memberships', async () => {
    await withSeedDatabase(async ({ databaseUrl, database }) => {
      const summary = await seedDatabase({
        targetUrl: databaseUrl,
        target: 'test',
        nodeEnv: 'test',
        confirmDatabase: database,
        password: 'DemoPasswordFirst123!',
        saltRounds: 4,
      });

      expect(summary.users).toMatchObject({ created: 2, existing: 0 });
      expect(summary.organizations).toMatchObject({ created: 1, existing: 0 });
      expect(summary.memberships).toMatchObject({ created: 2, existing: 0 });

      const users = await query(
        databaseUrl,
        `SELECT email FROM users WHERE email = ANY($1::text[]) ORDER BY email`,
        [[OWNER_EMAIL, MEMBER_EMAIL]]
      );
      expect(users.rowCount).toBe(2);

      const memberships = await query(
        databaseUrl,
        `SELECT m.role, m.status, m.joined_at IS NOT NULL AS has_joined_at, u.email
         FROM organization_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.organization_id = (SELECT id FROM organizations WHERE slug = $1)
         ORDER BY u.email`,
        [ORGANIZATION_SLUG]
      );
      expect(memberships.rowCount).toBe(2);
      expect(memberships.rows.map((row) => row.role).sort()).toEqual(['member', 'owner']);
      expect(
        memberships.rows.every(
          (row) => row.status === 'active' && row.has_joined_at === true
        )
      ).toBe(true);
    });
  });

  it('is idempotent, preserves passwords, and leaves unrelated records unchanged', async () => {
    await withSeedDatabase(async ({ databaseUrl, database }) => {
      const otherOwnerEmail = 'other.owner@knowledgeos.local';
      const unrelatedEmail = 'unrelated@knowledgeos.local';
      const otherOwnerPasswordHash = await bcrypt.hash('OtherOwnerPassword123!', 4);
      const unrelatedPasswordHash = await bcrypt.hash('UnrelatedPassword123!', 4);

      const otherOwner = await query(
        databaseUrl,
        `INSERT INTO users (email, password_hash, first_name, last_name, email_verified, email_verified_at)
         VALUES ($1, $2, 'Other', 'Owner', true, now())
         RETURNING id`,
        [otherOwnerEmail, otherOwnerPasswordHash]
      );
      const unrelated = await query(
        databaseUrl,
        `INSERT INTO users (email, password_hash, first_name, last_name, email_verified, email_verified_at)
         VALUES ($1, $2, 'Unrelated', 'User', true, now())
         RETURNING id`,
        [unrelatedEmail, unrelatedPasswordHash]
      );

      const demoOrg = await query(
        databaseUrl,
        `INSERT INTO organizations (name, slug, owner_id)
         VALUES ('KnowledgeOS Demo', $1, $2)
         RETURNING id`,
        [ORGANIZATION_SLUG, otherOwner.rows[0].id]
      );

      await query(
        databaseUrl,
        `INSERT INTO organization_members (user_id, organization_id, role, status, joined_at)
         VALUES ($1, $2, 'owner', 'active', now())`,
        [otherOwner.rows[0].id, demoOrg.rows[0].id]
      );

      const untouchedOrg = await query(
        databaseUrl,
        `INSERT INTO organizations (name, slug, owner_id)
         VALUES ('Untouched Org', 'untouched-org', $1)
         RETURNING id`,
        [unrelated.rows[0].id]
      );

      await query(
        databaseUrl,
        `INSERT INTO organization_members (user_id, organization_id, role, status, joined_at)
         VALUES ($1, $2, 'member', 'active', now())`,
        [unrelated.rows[0].id, untouchedOrg.rows[0].id]
      );

      const first = await seedDatabase({
        targetUrl: databaseUrl,
        target: 'test',
        nodeEnv: 'test',
        confirmDatabase: database,
        password: 'DemoPasswordFirst123!',
        saltRounds: 4,
      });

      expect(first.users).toMatchObject({ created: 2, existing: 0 });
      expect(first.organizations).toMatchObject({ created: 0, existing: 1 });
      expect(first.memberships).toMatchObject({ created: 2, existing: 0 });

      const oldOwnerHash = await bcrypt.hash('OldSeedOwnerPassword123!', 4);
      const oldMemberHash = await bcrypt.hash('OldSeedMemberPassword123!', 4);
      await query(
        databaseUrl,
        'UPDATE users SET password_hash = $1 WHERE email = $2',
        [oldOwnerHash, OWNER_EMAIL]
      );
      await query(
        databaseUrl,
        'UPDATE users SET password_hash = $1 WHERE email = $2',
        [oldMemberHash, MEMBER_EMAIL]
      );

      const second = await seedDatabase({
        targetUrl: databaseUrl,
        target: 'test',
        nodeEnv: 'test',
        confirmDatabase: database,
        password: 'DemoPasswordSecond456!',
        saltRounds: 4,
      });

      expect(second.users).toMatchObject({ created: 0, existing: 2 });
      expect(second.organizations).toMatchObject({ created: 0, existing: 1 });
      expect(second.memberships).toMatchObject({ created: 0, existing: 2 });

      const after = await query(
        databaseUrl,
        `SELECT email, password_hash FROM users WHERE email = ANY($1::text[])`,
        [[OWNER_EMAIL, MEMBER_EMAIL, otherOwnerEmail, unrelatedEmail]]
      );
      const hashesAfter = Object.fromEntries(after.rows.map((row) => [row.email, row.password_hash]));

      expect(hashesAfter[OWNER_EMAIL]).toBe(oldOwnerHash);
      expect(hashesAfter[MEMBER_EMAIL]).toBe(oldMemberHash);
      expect(hashesAfter[otherOwnerEmail]).toBe(otherOwnerPasswordHash);
      expect(hashesAfter[unrelatedEmail]).toBe(unrelatedPasswordHash);

      const demoOrganization = await query(
        databaseUrl,
        'SELECT owner_id FROM organizations WHERE slug = $1',
        [ORGANIZATION_SLUG]
      );
      expect(demoOrganization.rows[0].owner_id).toBe(otherOwner.rows[0].id);

      const demoMemberships = await query(
        databaseUrl,
        `SELECT u.email, m.role, m.status, m.joined_at IS NOT NULL AS has_joined_at
         FROM organization_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.organization_id = $1
         ORDER BY u.email`,
        [demoOrg.rows[0].id]
      );
      expect(demoMemberships.rowCount).toBe(3);
      expect(demoMemberships.rows.find((row) => row.email === OWNER_EMAIL).role).toBe('admin');
      expect(demoMemberships.rows.find((row) => row.email === MEMBER_EMAIL).role).toBe('member');
      expect(demoMemberships.rows.find((row) => row.email === otherOwnerEmail).role).toBe('owner');
      expect(
        demoMemberships.rows.every(
          (row) => row.status === 'active' && row.has_joined_at === true
        )
      ).toBe(true);

      const untouched = await query(
        databaseUrl,
        `SELECT o.name, o.owner_id, count(m.id)::int AS membership_count
         FROM organizations o
         LEFT JOIN organization_members m ON m.organization_id = o.id
         WHERE o.id = $1
         GROUP BY o.id, o.name, o.owner_id`,
        [untouchedOrg.rows[0].id]
      );
      expect(untouched.rows[0]).toMatchObject({
        name: 'Untouched Org',
        membership_count: 1,
      });
      expect(untouched.rows[0].owner_id).toBe(unrelated.rows[0].id);
    });
  });

  it('rejects a database that has not applied migration 009', async () => {
    await withSeedDatabase(
      async ({ databaseUrl, database }) => {
        await expect(
          seedDatabase({
            targetUrl: databaseUrl,
            target: 'test',
            nodeEnv: 'test',
            confirmDatabase: database,
            password: 'DemoPasswordFirst123!',
            saltRounds: 4,
          })
        ).rejects.toThrow(/Migration 009 has not been applied/);

        const users = await query(databaseUrl, 'SELECT count(*)::int AS count FROM users');
        const memberships = await query(
          databaseUrl,
          'SELECT count(*)::int AS count FROM organization_members'
        );
        expect(users.rows[0].count).toBe(0);
        expect(memberships.rows[0].count).toBe(0);
      },
      { migrations: migrationsBefore009 }
    );
  });
});

function runCli(overrides = {}) {
  return spawnSync(process.execPath, [backendSeedPath], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      SEED_TARGET: 'test',
      SEED_CONFIRM_DATABASE: 'knowledgeos_cli_test',
      SEED_DEMO_PASSWORD: passwordSentinel,
      BCRYPT_SALT_ROUNDS: '4',
      DATABASE_URL: `postgresql://postgres:${urlSentinel}@localhost:5432/knowledgeos`,
      SEED_DATABASE_URL: `postgresql://postgres:${urlSentinel}@localhost:5432/knowledgeos_cli_test`,
      ...overrides,
    },
    encoding: 'utf8',
  });
}

describe('seed CLI safety', () => {
  const cases = [
    {
      name: 'does not fall back to DATABASE_URL when SEED_DATABASE_URL is missing',
      overrides: { SEED_DATABASE_URL: '' },
      expected: /SEED_DATABASE_URL is required/,
    },
    {
      name: 'refuses protected databases',
      overrides: {
        SEED_DATABASE_URL: `postgresql://postgres:${urlSentinel}@localhost:5432/knowledgeos`,
        SEED_CONFIRM_DATABASE: 'knowledgeos',
      },
      expected: /protected database/,
    },
    {
      name: 'refuses production-like database names',
      overrides: {
        SEED_DATABASE_URL: `postgresql://postgres:${urlSentinel}@localhost:5432/knowledgeos_production`,
        SEED_CONFIRM_DATABASE: 'knowledgeos_production',
      },
      expected: /production-like/,
    },
    {
      name: 'requires SEED_CONFIRM_DATABASE to match the target',
      overrides: { SEED_CONFIRM_DATABASE: 'knowledgeos_cli_wrong' },
      expected: /must exactly match/,
    },
    {
      name: 'requires SEED_TARGET to be development or test',
      overrides: { SEED_TARGET: 'staging' },
      expected: /SEED_TARGET/,
    },
    {
      name: 'requires SEED_TARGET to match NODE_ENV',
      overrides: { NODE_ENV: 'development' },
      expected: /must match NODE_ENV/,
    },
    {
      name: 'requires a seed password of at least 8 characters',
      overrides: { SEED_DEMO_PASSWORD: 'short' },
      expected: /at least 8/,
    },
    {
      name: 'rejects invalid bcrypt salt rounds',
      overrides: { BCRYPT_SALT_ROUNDS: '3' },
      expected: /BCRYPT_SALT_ROUNDS/,
    },
  ];

  it.each(cases)('$name', ({ overrides, expected }) => {
    const result = runCli(overrides);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toMatch(expected);
    expect(output).not.toContain(passwordSentinel);
    expect(output).not.toContain(urlSentinel);
  });
});

describe('seed CLI success', () => {
  it('seeds an isolated database and is idempotent without printing secrets', async () => {
    await withSeedDatabase(async ({ databaseUrl, database }) => {
      const baseEnv = {
        SEED_DATABASE_URL: databaseUrl,
        SEED_TARGET: 'test',
        NODE_ENV: 'test',
        SEED_CONFIRM_DATABASE: database,
        SEED_DEMO_PASSWORD: 'CliFirstPassword123!',
        BCRYPT_SALT_ROUNDS: '4',
      };

      const first = spawnSync(process.execPath, [backendSeedPath], {
        env: { ...process.env, ...baseEnv },
        encoding: 'utf8',
      });

      expect(first.status).toBe(0);
      expect(first.stdout).toContain('KnowledgeOS seed complete.');
      expect(first.stdout).toContain('2 created');
      expect(first.stdout).toContain('1 created');
      expect(first.stdout).not.toContain('CliFirstPassword123!');

      const second = spawnSync(process.execPath, [backendSeedPath], {
        env: { ...process.env, ...baseEnv, SEED_DEMO_PASSWORD: 'CliSecondPassword456!' },
        encoding: 'utf8',
      });

      expect(second.status).toBe(0);
      expect(second.stdout).toContain('0 created');
      expect(second.stdout).not.toContain('CliSecondPassword456!');
    });
  });
});