const { Pool } = require('pg');
const { env } = require('./env');

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('connect', async (client) => {
  // Ensure pgvector extension is available
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');
});

pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL pool error:', err);
});

/**
 * Execute a SQL query with parameters.
 * @param {string} text - SQL query string
 * @param {unknown[]} [params] - Query parameters
 * @returns {Promise<import('pg').QueryResult>}
 */
async function query(text, params) {
  const start = Date.now();
  const res = await pool.query(text, params);
  const duration = Date.now() - start;
  if (env.NODE_ENV === 'development') {
    console.log('Executed query', {
      text: text.substring(0, 100),
      duration,
      rows: res.rowCount,
    });
  }
  return res;
}

/**
 * Get a client from the pool.
 * @returns {Promise<import('pg').PoolClient>}
 */
async function getClient() {
  return pool.connect();
}

/**
 * Close the PostgreSQL pool.
 * @returns {Promise<void>}
 */
async function closePool() {
  await pool.end();
}

module.exports = {
  pool,
  query,
  getClient,
  closePool,
};
