/**
 * Shared OpenAI client instance.
 * Created once and used by embedding and chat services.
 */

const { OpenAI } = require('openai');
const { env } = require('../config/env');

const openai = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
});

module.exports = {
  openai,
  EMBEDDING_MODEL: env.OPENAI_EMBEDDING_MODEL,
  CHAT_MODEL: env.OPENAI_CHAT_MODEL,
  EXPECTED_DIMENSIONS: parseInt(env.EMBEDDING_DIMENSIONS, 10),
};