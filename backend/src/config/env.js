require('dotenv').config();
const z = require('zod');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.string().default('4000'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(1),
  JWT_REFRESH_SECRET: z.string().min(1),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('7d'),
  BCRYPT_SALT_ROUNDS: z.string().default('12'),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  OPENAI_CHAT_MODEL: z.string().default('gpt-4o-mini'),
  EMBEDDING_DIMENSIONS: z.string().default('1536'),
  EMBEDDING_BATCH_SIZE: z.string().default('100'),
  CHUNK_SIZE_TOKENS: z.string().default('800'),
  CHUNK_OVERLAP_TOKENS: z.string().default('120'),
  RAG_TOP_K: z.string().default('5'),
  BULLMQ_CONCURRENCY: z.string().default('2'),
  BULLMQ_DEFAULT_ATTEMPTS: z.string().default('3'),
  AWS_REGION: z.string().min(1),
  AWS_ACCESS_KEY_ID: z.string().min(1),
  AWS_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_PRESIGNED_UPLOAD_EXPIRY: z.string().default('900'),
  S3_PRESIGNED_GET_EXPIRY: z.string().default('3600'),
  FRONTEND_URL: z.string().url(),
  API_URL: z.string().url().optional(),
  INTERNAL_SERVICE_TOKEN: z.string().min(1),
  // Cookie configuration
  COOKIE_SECURE: z.string().default('false'),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_DOMAIN: z.string().optional(),
  // Email verification
  EMAIL_VERIFICATION_URL: z.string().url().optional(),
  // SMTP configuration
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().optional(),
  SMTP_SECURE: z.string().default('false'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().email().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.format());
  process.exit(1);
}

const env = parsed.data;

const isDevelopment = env.NODE_ENV === 'development';
const isProduction = env.NODE_ENV === 'production';

module.exports = {
  env,
  isDevelopment,
  isProduction,
};
