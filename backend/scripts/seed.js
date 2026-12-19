'use strict';

const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const OWNER_EMAIL = 'seed.owner@knowledgeos.local';
const MEMBER_EMAIL = 'seed.member@knowledgeos.local';
const ORGANIZATION_NAME = 'KnowledgeOS Demo';
const ORGANIZATION_SLUG = 'knowledgeos-demo';
const OWNER_FIRST_NAME = 'Seed';
const OWNER_LAST_NAME = 'Owner';
const MEMBER_FIRST_NAME = 'Seed';
const MEMBER_LAST_NAME = 'Member';
const DEFAULT_SALT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 8;
const PROTECTED_DATABASE_NAMES = new Set([
  'knowledgeos',
  'postgres',
  'template0',
  'template1',
]);
const PRODUCTION_DATABASE_PATTERN = /(prod|production)/i;

class SeedSafetyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SeedSafetyError';
    this.code = 'SEED_SAFETY_ERROR';
  }
}

function parseDatabaseName(connectionString) {
  let url;

  try {
    url = new URL(connectionString);
  } catch (_error) {
    throw new SeedSafetyError('SEED_DATABASE_URL must be a valid PostgreSQL connection string.');
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new SeedSafetyError('SEED_DATABASE_URL must be a PostgreSQL connection string.');
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!databaseName) {
    throw new SeedSafetyError('SEED_DATABASE_URL must include a database name.');
  }

  return databaseName;
}

function assertSafeSeedTarget({
  targetUrl,
  target,
  nodeEnv,
  confirmDatabase,
}) {
  if (target !== 'development' && target !== 'test') {
    throw new SeedSafetyError(
      'SEED_TARGET must be explicitly set to "development" or "test".'
    );
  }

  if (nodeEnv !== 'development' && nodeEnv !== 'test') {
    throw new SeedSafetyError(
      'NODE_ENV must be explicitly set to "development" or "test"; refusing to guess.'
    );
  }

  if (nodeEnv !== target) {
    throw new SeedSafetyError(
      `SEED_TARGET (${target}) must match NODE_ENV (${nodeEnv}).`
    );
  }

  if (!targetUrl) {
    throw new SeedSafetyError(
      'SEED_DATABASE_URL is required; refusing to fall back to DATABASE_URL.'
    );
  }

  const databaseName = parseDatabaseName(targetUrl);

  if (PROTECTED_DATABASE_NAMES.has(databaseName)) {
    throw new SeedSafetyError(
      `Refusing to seed protected database "${databaseName}". Use an isolated development/test database.`
    );
  }

  if (PRODUCTION_DATABASE_PATTERN.test(databaseName)) {
    throw new SeedSafetyError(
      `Refusing to seed database "${databaseName}" because it looks production-like.`
    );
  }

  if (!confirmDatabase || confirmDatabase !== databaseName) {
    throw new SeedSafetyError(
      `SEED_CONFIRM_DATABASE must exactly match the target database name ("${databaseName}").`
    );
  }

  return { databaseName, target, nodeEnv };
}

function resolveSaltRounds(value) {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_SALT_ROUNDS;
  }

  const rounds = Number(value);

  if (!Number.isInteger(rounds) || rounds < 4 || rounds > 15) {
    throw new Error('BCRYPT_SALT_ROUNDS must be an integer between 4 and 15.');
  }

  return rounds;
}

async function assertSeedSchema(client) {
  const { rows: tables } = await client.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [['users', 'organizations', 'organization_members']]
  );

  const foundTables = new Set(tables.map((row) => row.table_name));
  const missingTables = ['users', 'organizations', 'organization_members'].filter(
    (table) => !foundTables.has(table)
  );

  if (missingTables.length > 0) {
    throw new Error(
      `Database is not fully migrated. Missing tables: ${missingTables.join(
        ', '
      )}. Run npm run db:migrate first.`
    );
  }

  const { rows: columns } = await client.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'organization_members'
       AND column_name = ANY($1::text[])`,
    [['role', 'status', 'joined_at']]
  );

  const presentColumns = new Set(columns.map((row) => row.column_name));
  const missingColumns = ['role', 'status', 'joined_at'].filter(
    (column) => !presentColumns.has(column)
  );

  if (missingColumns.length > 0) {
    throw new Error(
      `Migration 009 has not been applied: organization_members is missing ${missingColumns.join(
        ', '
      )}. Run migrations 001-009 first.`
    );
  }
}

async function ensureUser(client, { email, firstName, lastName, passwordHash }) {
  const existing = await client.query(
    'SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL',
    [email]
  );

  if (existing.rowCount > 0) {
    return { id: existing.rows[0].id, created: false };
  }

  const inserted = await client.query(
    `INSERT INTO users
      (email, password_hash, first_name, last_name, email_verified, email_verified_at)
     VALUES ($1, $2, $3, $4, true, now())
     RETURNING id`,
    [email, passwordHash, firstName, lastName]
  );

  return { id: inserted.rows[0].id, created: true };
}

async function ensureOrganization(client, { name, slug, ownerId }) {
  const existing = await client.query(
    'SELECT id, owner_id FROM organizations WHERE slug = $1 AND deleted_at IS NULL',
    [slug]
  );

  if (existing.rowCount > 0) {
    return {
      id: existing.rows[0].id,
      ownerId: existing.rows[0].owner_id,
      created: false,
    };
  }

  const inserted = await client.query(
    'INSERT INTO organizations (name, slug, owner_id) VALUES ($1, $2, $3) RETURNING id, owner_id',
    [name, slug, ownerId]
  );

  return {
    id: inserted.rows[0].id,
    ownerId: inserted.rows[0].owner_id,
    created: true,
  };
}

async function getMembership(client, { organizationId, userId }) {
  const result = await client.query(
    `SELECT id, role, status
     FROM organization_members
     WHERE user_id = $1 AND organization_id = $2`,
    [userId, organizationId]
  );

  return result.rowCount > 0 ? result.rows[0] : null;
}

async function insertMembership(client, { organizationId, userId, role }) {
  const result = await client.query(
    `INSERT INTO organization_members
      (user_id, organization_id, role, status, joined_at)
     VALUES ($1, $2, $3, 'active', now())
     RETURNING id, role, status`,
    [userId, organizationId, role]
  );

  return result.rows[0];
}

async function ensureMembership(client, { organizationId, userId, role }) {
  const existing = await getMembership(client, { organizationId, userId });

  if (existing) {
    return { ...existing, created: false };
  }

  return { ...(await insertMembership(client, { organizationId, userId, role })), created: true };
}

async function seedDatabase({
  targetUrl,
  target,
  nodeEnv,
  confirmDatabase,
  password,
  saltRounds,
  poolFactory = (connectionString) => new Pool({ connectionString, max: 1 }),
}) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      'Seed password is required via SEED_DEMO_PASSWORD and must be at least 8 characters.'
    );
  }

  const rounds = resolveSaltRounds(saltRounds);
  const safeTarget = assertSafeSeedTarget({
    targetUrl,
    target,
    nodeEnv,
    confirmDatabase,
  });

  const passwordHash = await bcrypt.hash(password, rounds);
  const pool = poolFactory(targetUrl);
  let client;
  let failure;

  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await assertSeedSchema(client);

    const owner = await ensureUser(client, {
      email: OWNER_EMAIL,
      firstName: OWNER_FIRST_NAME,
      lastName: OWNER_LAST_NAME,
      passwordHash,
    });

    const member = await ensureUser(client, {
      email: MEMBER_EMAIL,
      firstName: MEMBER_FIRST_NAME,
      lastName: MEMBER_LAST_NAME,
      passwordHash,
    });

    const organization = await ensureOrganization(client, {
      name: ORGANIZATION_NAME,
      slug: ORGANIZATION_SLUG,
      ownerId: owner.id,
    });

    const ownerMembership =
      organization.created || organization.ownerId === owner.id
        ? await ensureMembership(client, {
            organizationId: organization.id,
            userId: owner.id,
            role: 'owner',
          })
        : await ensureMembership(client, {
            organizationId: organization.id,
            userId: owner.id,
            role: 'admin',
          });

    const memberMembership = await ensureMembership(client, {
      organizationId: organization.id,
      userId: member.id,
      role: 'member',
    });

    await client.query('COMMIT');

    const users = {
      created: [owner, member].filter((user) => user.created).length,
      existing: 2 - [owner, member].filter((user) => user.created).length,
      ownerId: owner.id,
      memberId: member.id,
    };
    const organizations = {
      created: organization.created ? 1 : 0,
      existing: organization.created ? 0 : 1,
      id: organization.id,
    };
    const memberships = [ownerMembership, memberMembership];
    const membershipCreated = memberships.filter((membership) => membership.created).length;

    return {
      databaseName: safeTarget.databaseName,
      target: safeTarget.target,
      users,
      organizations,
      memberships: {
        created: membershipCreated,
        existing: memberships.length - membershipCreated,
        ownerMembershipId: ownerMembership.id,
        memberMembershipId: memberMembership.id,
      },
    };
  } catch (error) {
    failure = error;
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (_rollbackError) {
        // Preserve the original failure.
      }
    }
    throw error;
  } finally {
    if (client) client.release();

    try {
      await pool.end();
    } catch (closeError) {
      if (!failure) throw closeError;
    }
  }
}

async function runSeedCli() {
  try {
    const summary = await seedDatabase({
      targetUrl: process.env.SEED_DATABASE_URL,
      target: process.env.SEED_TARGET,
      nodeEnv: process.env.NODE_ENV,
      confirmDatabase: process.env.SEED_CONFIRM_DATABASE,
      password: process.env.SEED_DEMO_PASSWORD,
      saltRounds: process.env.BCRYPT_SALT_ROUNDS,
    });

    console.log('KnowledgeOS seed complete.');
    console.log(`Target database: ${summary.databaseName} (${summary.target})`);
    console.log(`Users: ${summary.users.created} created, ${summary.users.existing} existing`);
    console.log(
      `Organizations: ${summary.organizations.created} created, ${summary.organizations.existing} existing`
    );
    console.log(
      `Memberships: ${summary.memberships.created} created, ${summary.memberships.existing} existing`
    );
    console.log('Passwords and connection details were not printed.');
  } catch (error) {
    if (error instanceof SeedSafetyError) {
      console.error(`Seed aborted: ${error.message}`);
    } else {
      console.error(`Seed failed: ${error.message}`);
    }
    process.exitCode = 1;
  }
}

if (require.main === module) {
  runSeedCli();
}

module.exports = {
  DEFAULT_SALT_ROUNDS,
  MEMBER_EMAIL,
  ORGANIZATION_NAME,
  ORGANIZATION_SLUG,
  OWNER_EMAIL,
  SeedSafetyError,
  assertSafeSeedTarget,
  parseDatabaseName,
  resolveSaltRounds,
  runSeedCli,
  seedDatabase,
};