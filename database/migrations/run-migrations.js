#!/usr/bin/env node
/**
 * Migration runner for KnowledgeOS
 * Applies SQL migrations from database/migrations/ in order.
 */

import { Pool } from "pg";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL environment variable is required");
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

async function runMigrations() {
  const client = await pool.connect();
  try {
    // Create migrations tracking table
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        filename VARCHAR(255) NOT NULL UNIQUE,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    // Get already-applied migrations
    const { rows: applied } = await client.query("SELECT filename FROM schema_migrations");

    const appliedSet = new Set(applied.map((r) => r.filename));

    // List migration files
    // The SQL files live alongside this runner in database/migrations/.
    const migrationsDir = __dirname;
    const files = readdirSync(migrationsDir).sort();

    for (const file of files) {
      if (appliedSet.has(file)) continue;

      const sql = readFileSync(join(migrationsDir, file), "utf-8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`Applied migration: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`Failed migration: ${file}`, err);
        process.exit(1);
      }
    }

    console.log("All migrations applied successfully");
  } finally {
    client.release();
    await pool.end();
  }
}

runMigrations().catch((err) => {
  console.error("Migration runner failed:", err);
  process.exit(1);
});
