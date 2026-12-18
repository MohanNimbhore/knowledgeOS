const app = require('./app');
const { env } = require('./config/env');

const server = app.listen(env.PORT, () => {
  console.log(
    `KnowledgeOS API running on port ${env.PORT} (${env.NODE_ENV})`,
  );
});

/**
 * Graceful shutdown for the API server.
 * Closes the Express HTTP server and exits.
 * @param {string} signal - Signal name
 */
async function shutdown(signal) {
  // eslint-disable-next-line no-console
  console.log(`\nReceived ${signal}. Shutting down API server...`);
  try {
    server.close(() => {
      // eslint-disable-next-line no-console
      console.log('API server closed');
      process.exit(0);
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Error during API shutdown:', err.message);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('uncaughtException', (err) => {
  // eslint-disable-next-line no-console
  console.error('Uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (err) => {
  // eslint-disable-next-line no-console
  console.error('Unhandled rejection:', err);
  process.exit(1);
});

module.exports = server;
