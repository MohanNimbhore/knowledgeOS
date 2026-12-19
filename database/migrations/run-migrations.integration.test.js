import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runMigrations as migrate } from "./run-migrations.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, "..", "..");
const require = createRequire(join(repoRoot, "backend", "package.json"));
const dotenv = require("dotenv");
const { Client } = require("pg");

dotenv.config({ path: join(repoRoot, "backend", ".env") });

const baseUrl = process.env.DATABASE_URL;
const migrationsDir = __dirname;
const migrationFiles = (
  await readdir(migrationsDir)
)
  .filter((file) => file.endsWith(".sql"))
  .sort();
const migrationsBefore009 = migrationFiles.filter((file) => {
  const number = Number.parseInt(file.slice(0, 3), 10);
  return Number.isFinite(number) && number < 9;
});

let tempDatabaseCount = 0;

function withDatabase(url, database) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function createDatabase(database) {
  const client = new Client({
    connectionString: withDatabase(baseUrl, "postgres"),
  });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE ${quoteIdentifier(database)}`);
  } finally {
    await client.end();
  }
}

async function dropDatabase(database) {
  const client = new Client({
    connectionString: withDatabase(baseUrl, "postgres"),
  });
  await client.connect();
  try {
    await client.query(
      `DROP DATABASE IF EXISTS ${quoteIdentifier(database)} WITH (FORCE)`
    );
  } finally {
    await client.end();
  }
}

async function createTestDatabase(t) {
  const database = `knowledgeos_mig_${process.pid}_${++tempDatabaseCount}`;
  try {
    await createDatabase(database);
  } catch (error) {
    if (
      error.code === "42501" ||
      /permission denied to create database/i.test(error.message)
    ) {
      t.skip("PostgreSQL user cannot create temporary databases");
      return null;
    }
    throw error;
  }
  return database;
}

async function dropTestDatabase(database) {
  await dropDatabase(database).catch((error) => {
    console.error(`Failed to drop temporary database ${database}:`, error.message);
  });
}

async function withTestDatabase(t, callback) {
  const database = await createTestDatabase(t);
  if (!database) return;

  try {
    await callback(database);
  } finally {
    await dropTestDatabase(database);
  }
}

async function runMigrations(database, migrations = migrationsDir) {
  return migrate({
    migrationsDir: migrations,
    connectionString: withDatabase(baseUrl, database),
  });
}

async function withClient(database, callback) {
  const client = new Client({ connectionString: withDatabase(baseUrl, database) });
  await client.connect();
  try {
    return await callback(client);
  } finally {
    await client.end();
  }
}

async function expectPgError(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    return true;
  });
}

async function snapshot(database) {
  return withClient(database, async (client) => {
    const tables = (
      await client.query(
        `SELECT tablename
         FROM pg_tables
         WHERE schemaname = 'public' AND tablename <> 'schema_migrations'
         ORDER BY tablename`
      )
    ).rows.map((row) => row.tablename);

    const columns = {};
    const constraints = {};
    const indexes = {};
    const triggers = {};

    for (const table of tables) {
      columns[table] = (
        await client.query(
          `SELECT column_name, data_type, udt_name, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1
           ORDER BY ordinal_position`,
          [table]
        )
      ).rows.map((row) => ({
        column: row.column_name,
        type: row.data_type,
        udt: row.udt_name,
        nullable: row.is_nullable,
        default: row.column_default,
      }));

      constraints[table] = (
        await client.query(
          `SELECT c.conname, c.contype, pg_get_constraintdef(c.oid) AS definition
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = 'public' AND t.relname = $1
           ORDER BY c.conname`,
          [table]
        )
      ).rows.map((row) => ({
        name: row.conname,
        type: row.contype,
        definition: row.definition,
      }));

      indexes[table] = (
        await client.query(
          `SELECT indexname, indexdef
           FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = $1
           ORDER BY indexname`,
          [table]
        )
      ).rows.map((row) => ({ name: row.indexname, definition: row.indexdef }));

      triggers[table] = (
        await client.query(
          `SELECT tgname, pg_get_triggerdef(oid) AS definition
           FROM pg_trigger
           WHERE tgrelid = (
             SELECT oid FROM pg_class
             WHERE relnamespace = 'public'::regnamespace AND relname = $1
           )
           AND NOT tgisinternal
           ORDER BY tgname`,
          [table]
        )
      ).rows.map((row) => ({ name: row.tgname, definition: row.definition }));
    }

    const functions = (
      await client.query(
        `SELECT p.proname, pg_get_functiondef(p.oid) AS definition
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.prokind = 'f'
         ORDER BY p.proname`
      )
    ).rows.map((row) => ({ name: row.proname, definition: row.definition }));

    const extensions = (
      await client.query(
        `SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY extname`
      )
    ).rows.map((row) => row.extname);

    return {
      tables,
      columns,
      constraints,
      indexes,
      triggers,
      functions,
      extensions,
    };
  });
}

describe("migration integration", () => {
  it("applies 001 through 009 to a fresh database", async (t) => {
    if (!baseUrl) {
      t.skip("DATABASE_URL is not set");
      return;
    }

    await withTestDatabase(t, async (database) => {
      const applied = await runMigrations(database);

      assert.deepEqual(applied, migrationFiles);

      await withClient(database, async (client) => {
        const { rows } = await client.query(
          "SELECT filename FROM schema_migrations ORDER BY filename"
        );
        assert.deepEqual(
          rows.map((row) => row.filename),
          migrationFiles
        );

        const { rows: tableRows } = await client.query(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
        );
        const tables = tableRows.map((row) => row.tablename);
        for (const table of [
          "audit_logs",
          "invitations",
          "refresh_tokens",
          "organization_members",
        ]) {
          assert.ok(tables.includes(table), `missing table ${table}`);
        }

        const { rows: memberRows } = await client.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'organization_members' ORDER BY ordinal_position"
        );
        const memberColumns = memberRows.map((row) => row.column_name);
        assert.ok(memberColumns.includes("status"));
        assert.ok(memberColumns.includes("joined_at"));

        const { rows: indexRows } = await client.query(
          "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname"
        );
        const indexes = indexRows.map((row) => row.indexname);
        for (const index of [
          "idx_organization_members_org_role",
          "idx_organization_members_org_status",
          "idx_invitations_token",
          "idx_invitations_org_email",
          "idx_invitations_expires_at",
          "idx_invitations_inviter_id",
          "idx_audit_logs_org_created",
          "idx_audit_logs_user_created",
          "idx_audit_logs_action_created",
          "idx_audit_logs_created_at",
        ]) {
          assert.ok(indexes.includes(index), `missing index ${index}`);
        }

        const { rows: triggerRows } = await client.query(
          "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname"
        );
        const triggers = triggerRows.map((row) => row.tgname);
        for (const trigger of [
          "users_updated_at",
          "organizations_updated_at",
          "organization_members_updated_at",
          "documents_updated_at",
          "document_chunks_updated_at",
        ]) {
          assert.ok(triggers.includes(trigger), `missing trigger ${trigger}`);
        }
      });
    });
  });

  it("does not reapply migrations on rerun and preserves new rows", async (t) => {
    if (!baseUrl) {
      t.skip("DATABASE_URL is not set");
      return;
    }

    await withTestDatabase(t, async (database) => {
      assert.deepEqual(await runMigrations(database), migrationFiles);

      await withClient(database, async (client) => {
        await client.query(
          `INSERT INTO users (id, email, password_hash, email_verified)
           VALUES ('99999999-9999-4999-8999-999999999999', 'sentinel@example.com', 'hash', true)`
        );

        const { rows: before } = await client.query(
          "SELECT filename, applied_at FROM schema_migrations ORDER BY filename"
        );

        assert.deepEqual(await runMigrations(database), []);

        const { rows: after } = await client.query(
          "SELECT filename, applied_at FROM schema_migrations ORDER BY filename"
        );
        assert.deepEqual(after, before);

        const { rowCount } = await client.query(
          "SELECT 1 FROM users WHERE email = 'sentinel@example.com'"
        );
        assert.equal(rowCount, 1);
      });
    });
  });

  it("preserves pre-009 data, defaults status, and makes 009 idempotent", async (t) => {
    if (!baseUrl) {
      t.skip("DATABASE_URL is not set");
      return;
    }

    await withTestDatabase(t, async (database) => {
      const tempDir = await mkdtemp(join(tmpdir(), "knowledgeos-migrations-"));

      try {
        for (const file of migrationsBefore009) {
          await copyFile(join(migrationsDir, file), join(tempDir, file));
        }

        assert.deepEqual(await runMigrations(database, tempDir), migrationsBefore009);

        const userId = "11111111-1111-4111-8111-111111111111";
        const organizationId = "22222222-2222-4222-8222-222222222222";

        await withClient(database, async (client) => {
          await client.query(
            `INSERT INTO users (id, email, password_hash, email_verified)
             VALUES ($1, 'legacy@example.com', 'legacy-hash', true)`,
            [userId]
          );
          await client.query(
            `INSERT INTO organizations (id, name, slug, owner_id)
             VALUES ($1, 'Legacy Org', 'legacy-org', $2)`,
            [organizationId, userId]
          );
          await client.query(
            `INSERT INTO organization_members (user_id, organization_id, role)
             VALUES ($1, $2, 'owner')`,
            [userId, organizationId]
          );

          const { rows: before } = await client.query(
            `SELECT id, user_id, role, created_at, updated_at
             FROM organization_members`
          );
          assert.equal(before.length, 1);

          await copyFile(
            join(migrationsDir, "009_reconcile_schema.sql"),
            join(tempDir, "009_reconcile_schema.sql")
          );

          assert.deepEqual(await runMigrations(database, tempDir), [
            "009_reconcile_schema.sql",
          ]);

          const { rows: after } = await client.query(
            `SELECT id, user_id, role, status, joined_at, created_at, updated_at
             FROM organization_members`
          );
          assert.equal(after.length, 1);
          assert.equal(after[0].id, before[0].id);
          assert.equal(after[0].user_id, userId);
          assert.equal(after[0].role, "owner");
          assert.equal(after[0].status, "active");
          assert.equal(after[0].joined_at, null);
          assert.equal(
            after[0].created_at.toISOString(),
            before[0].created_at.toISOString()
          );
          assert.equal(
            after[0].updated_at.toISOString(),
            before[0].updated_at.toISOString()
          );

          const migrationSql = await readFile(
            join(migrationsDir, "009_reconcile_schema.sql"),
            "utf8"
          );
          await client.query(migrationSql);
          await client.query(migrationSql);

          const { rows: idempotent } = await client.query(
            "SELECT status, joined_at FROM organization_members"
          );
          assert.equal(idempotent[0].status, "active");
          assert.equal(idempotent[0].joined_at, null);

          const { rows: timestampsBefore } = await client.query(
            "SELECT filename, applied_at FROM schema_migrations ORDER BY filename"
          );
          assert.deepEqual(await runMigrations(database, tempDir), []);
          const { rows: timestampsAfter } = await client.query(
            "SELECT filename, applied_at FROM schema_migrations ORDER BY filename"
          );
          assert.deepEqual(timestampsAfter, timestampsBefore);
        });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  it("enforces membership constraints and updated_at triggers", async (t) => {
    if (!baseUrl) {
      t.skip("DATABASE_URL is not set");
      return;
    }

    await withTestDatabase(t, async (database) => {
      await runMigrations(database);

      const userId = "33333333-3333-4333-8333-333333333333";
      const organizationId = "44444444-4444-4444-8444-444444444444";
      const missingOrganizationId = "00000000-0000-4000-8000-000000000000";

      await withClient(database, async (client) => {
        await client.query(
          `INSERT INTO users (id, email, password_hash, email_verified)
           VALUES ($1, 'constraints@example.com', 'hash', true)`,
          [userId]
        );
        await client.query(
          `INSERT INTO organizations (id, name, slug, owner_id)
           VALUES ($1, 'Constraints Org', 'constraints-org', $2)`,
          [organizationId, userId]
        );
        await client.query(
          `INSERT INTO organization_members (user_id, organization_id, role)
           VALUES ($1, $2, 'owner')`,
          [userId, organizationId]
        );

        await expectPgError(
          client.query(
            `INSERT INTO organization_members (user_id, organization_id, role)
             VALUES ($1, $2, 'superuser')`,
            [userId, organizationId]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            "UPDATE organization_members SET status = 'bogus' WHERE user_id = $1",
            [userId]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            `INSERT INTO organization_members (user_id, organization_id, role)
             VALUES ($1, $2, 'member')`,
            [userId, organizationId]
          ),
          "23505"
        );

        await expectPgError(
          client.query(
            `INSERT INTO organization_members (user_id, organization_id, role)
             VALUES ($1, $2, 'member')`,
            [userId, missingOrganizationId]
          ),
          "23503"
        );

        const { rows: before } = await client.query(
          "SELECT updated_at FROM users WHERE id = $1",
          [userId]
        );
        await client.query("UPDATE users SET email_verified = false WHERE id = $1", [
          userId,
        ]);
        const { rows: after } = await client.query(
          "SELECT updated_at FROM users WHERE id = $1",
          [userId]
        );

        assert.ok(
          after[0].updated_at > before[0].updated_at,
          "users_updated_at trigger should update updated_at"
        );

        const { rows: memberBefore } = await client.query(
          "SELECT updated_at FROM organization_members WHERE user_id = $1",
          [userId]
        );
        await client.query(
          "UPDATE organization_members SET status = 'inactive' WHERE user_id = $1",
          [userId]
        );
        const { rows: memberAfter } = await client.query(
          "SELECT updated_at, status FROM organization_members WHERE user_id = $1",
          [userId]
        );

        assert.equal(memberAfter[0].status, "inactive");
        assert.ok(
          memberAfter[0].updated_at > memberBefore[0].updated_at,
          "organization_members_updated_at trigger should update updated_at"
        );
      });
    });
  });

  it("matches schema.sql catalog on a fresh database", async (t) => {
    if (!baseUrl) {
      t.skip("DATABASE_URL is not set");
      return;
    }

    await withTestDatabase(t, async (migrated) => {
      await withTestDatabase(t, async (schema) => {
        await runMigrations(migrated);

        const schemaSql = await readFile(join(repoRoot, "database/schema.sql"), "utf8");
        await withClient(schema, async (client) => {
          await client.query(schemaSql);
        });

        assert.deepStrictEqual(await snapshot(migrated), await snapshot(schema));
      });
    });
  });
});