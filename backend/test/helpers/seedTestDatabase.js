'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dotenv = require('dotenv');
const { pathToFileURL } = require('url');
const { Client } = require('pg');

const repoRoot = path.join(__dirname, '..', '..', '..');
const migrationsDir = path.join(repoRoot, 'database', 'migrations');
const runnerPath = path.join(migrationsDir, 'run-migrations.js');
const backendEnvPath = path.join(repoRoot, 'backend', '.env');

function getBaseDatabaseUrl() {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }

  try {
    return dotenv.parse(fs.readFileSync(backendEnvPath, 'utf8')).DATABASE_URL;
  } catch (_error) {
    return null;
  }
}

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function buildUrl(baseUrl, database) {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function createDatabase(database, baseUrl) {
  const client = new Client({ connectionString: buildUrl(baseUrl, 'postgres') });
  await client.connect();

  try {
    await client.query(`CREATE DATABASE ${quoteIdentifier(database)}`);
  } finally {
    await client.end();
  }
}

async function dropDatabase(database, baseUrl) {
  const client = new Client({ connectionString: buildUrl(baseUrl, 'postgres') });
  await client.connect();

  try {
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

function applyMigrations(databaseUrl) {
  const result = spawnSync(process.execPath, [runnerPath], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  });

  if (result.status !== 0) {
    throw new Error(
      `Migration failed for isolated seed test database:\n${result.stdout}\n${result.stderr}`
    );
  }
}

async function applyMigrationSubset(databaseUrl, filenames) {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'knowledgeos-migrations-'));
  const runnerUrl = pathToFileURL(runnerPath).href;

  try {
    await Promise.all(
      filenames.map(async (file) => {
        await fs.promises.copyFile(path.join(migrationsDir, file), path.join(tempDir, file));
      })
    );

    const script = `import { runMigrations } from ${JSON.stringify(
      runnerUrl
    )}; await runMigrations({ migrationsDir: process.env.MIGRATIONS_DIR, connectionString: process.env.DATABASE_URL });`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, MIGRATIONS_DIR: tempDir, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
    });

    if (result.status !== 0) {
      throw new Error(
        `Migration failed for isolated seed test database:\n${result.stdout}\n${result.stderr}`
      );
    }
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

let databaseCounter = 0;

async function withSeedDatabase(callback, { migrations } = {}) {
  const baseUrl = getBaseDatabaseUrl();

  if (!baseUrl) {
    throw new Error(
      'DATABASE_URL is not available; cannot create an isolated seed test database.'
    );
  }

  const database = `knowledgeos_seed_test_${process.pid}_${++databaseCounter}`;
  const databaseUrl = buildUrl(baseUrl, database);

  await createDatabase(database, baseUrl);

  try {
    if (migrations) {
      await applyMigrationSubset(databaseUrl, migrations);
    } else {
      applyMigrations(databaseUrl);
    }
    return await callback({ database, databaseUrl });
  } finally {
    await dropDatabase(database, baseUrl);
  }
}

module.exports = {
  applyMigrationSubset,
  applyMigrations,
  buildUrl,
  dropDatabase,
  getBaseDatabaseUrl,
  withSeedDatabase,
};