const { env } = require('./env');

const redisUrl = new URL(env.REDIS_URL);

const redisConfig = {
  host: redisUrl.hostname,
  port: parseInt(redisUrl.port || '6379', 10),
  ...(redisUrl.password ? { password: redisUrl.password } : {}),
};

const bullMQConfig = {
  connection: redisConfig,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
    removeOnComplete: 100,
    removeOnFail: 50,
  },
};

const queues = {
  documentIngestion: 'document-ingestion',
};

module.exports = {
  redisConfig,
  bullMQConfig,
  queues,
};
