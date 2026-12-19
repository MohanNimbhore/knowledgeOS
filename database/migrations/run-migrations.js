#!/usr/bin/env node
/**
 * Migration runner for KnowledgeOS
 * Applies SQL migrations from database/migrations/ in order.
 */

import { createRequire } from "module";
import { readFileSync, readdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

// Resolve __dirname equivalent for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Create require anchored to backend/package.json so pg and dotenv
// resolve from backend/node_modules where they are declared dependencies,
// rather than relying on accidental root-level workspace hoisting.
const require = createRequire(join(__dirname, "..", "..", "backend", "package.json"));

const dotenv = require("dotenv");
const { Pool } = require("pg");

// Load backend environment variables (DATABASE_URL, etc.)
const envPath = join(__dirname, "..", "..", "backend", ".env");
dotenv.config({ path: envPath });

/**
 * Resolve the migrations directory path.
 * @returns {string} Absolute path to the migrations directory
 */
export function getMigrationsDir() {
  return __dirname;
}

/**
 * List migration files (SQL only, sorted lexicographically).
 * @param {string} [migrationsDir] Directory to scan; defaults to the migrations directory.
 * @returns {string[]} Sorted array of .sql migration filenames
 */
export function listMigrationFiles(migrationsDir = __dirname) {
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

/**
 * Apply all unapplied migrations to a database.
 *
 * @param {object} [options]
 * @param {string} [options.migrationsDir] Directory containing .sql files.
 * @param {string} [options.connectionString] PostgreSQL connection string.
 * @returns {Promise<string[]>} Filenames of migrations applied in this run.
 */
export async function runMigrations({
  migrationsDir = __dirname,
  connectionString = process.env.DATABASE_URL,
} = {}) {
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const pool = new Pool({ connectionString });
  const appliedFiles = [];

  try {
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
      const { rows: applied } = await client.query(
        "SELECT filename FROM schema_migrations"
      );
      const appliedSet = new Set(applied.map((r) => r.filename));

      // List migration files (SQL only, sorted lexicographically)
      const files = listMigrationFiles(migrationsDir);

      for (const file of files) {
        if (appliedSet.has(file)) continue;

        const sql = readFileSync(join(migrationsDir, file), "utf-8");
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query(
            "INSERT INTO schema_migrations (filename) VALUES ($1)",
            [file]
          );
          await client.query("COMMIT");
          appliedFiles.push(file);
          console.log(`Applied migration: ${file}`);
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        }
      }

      console.log("All migrations applied successfully");
      return appliedFiles;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

// Only run migrations when executed directly, not when imported (e.g. for tests)
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL environment variable is required");
    process.exit(1);
  }

  runMigrations().catch((err) => {
    console.error("Migration runner failed:", err);
    process.exit(1);
  });
}
