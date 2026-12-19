'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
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

let databaseCounter = 0;

async function withSeedDatabase(callback) {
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
    applyMigrations(databaseUrl);
    return await callback({ database, databaseUrl });
  } finally {
    await dropDatabase(database, baseUrl);
  }
}

module.exports = {
  applyMigrations,
  buildUrl,
  dropDatabase,
  getBaseDatabaseUrl,
  withSeedDatabase,
};