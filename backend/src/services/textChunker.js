/**
 * Text chunking service.
 * Splits text into token-based chunks with configurable size and overlap.
 * Preserves document ID, chunk order, and page metadata.
 *
 * Tokenizer: gpt-3-encoder (cl100k_base / GPT-3.5/4 family).
 * This is an approximation of the OpenAI text-embedding-3-small tokenizer.
 * For production, consider using the official @openai/tiktoken or
 * OpenAI's token counting API for exact counts.
 */

const { encode: encodeTokensRaw, decode: decodeTokensRaw } = require('gpt-3-encoder');

// Default configuration (matches OpenAI text-embedding-3-small approximate tokenizer)
const DEFAULT_CHUNK_SIZE_TOKENS = 800;
const DEFAULT_CHUNK_OVERLAP_TOKENS = 120;

/**
 * Count tokens in a text string using cl100k_base encoding.
 * @param {string} text - Text to count
 * @returns {number} Token count
 */
function countTokens(text) {
  if (!text || text.length === 0) return 0;
  return encodeTokensRaw(text).length;
}

/**
 * Encode text to tokens using cl100k_base.
 * @param {string} text - Text to encode
 * @returns {number[]} Token array
 */
function encodeTokens(text) {
  if (!text || text.length === 0) return [];
  return encodeTokensRaw(text);
}

/**
 * Decode tokens back to text.
 * @param {number[]} tokens - Token array
 * @returns {string} Decoded text
 */
function decodeTokens(tokens) {
  if (!tokens || tokens.length === 0) return '';
  return decodeTokensRaw(tokens);
}

/**
 * Create a unique chunk identifier.
 * @param {string} documentId - Document UUID
 * @param {number} chunkIndex - Chunk index within document
 * @returns {string} Unique chunk ID
 */
function createChunkId(documentId, chunkIndex) {
  return `chunk-${documentId}-${chunkIndex}`;
}

/**
 * Split text into overlapping token-based chunks.
 *
 * Algorithm:
 * 1. Encode the full text to tokens.
 * 2. Slide a window of `chunkSize` tokens with `overlap` tokens overlap.
 * 3. Decode each window back to text.
 * 4. Skip empty chunks.
 * 5. Preserve order and page metadata.
 *
 * @param {Object} params - Chunking parameters
 * @param {string} params.documentId - Document UUID
 * @param {Array<{ page: number, text: string }>} params.pages - Parsed pages
 * @param {number} [params.chunkSizeTokens=800] - Max tokens per chunk
 * @param {number} [params.chunkOverlapTokens=120] - Overlap tokens between chunks
 * @returns {Promise<Array<{ id: string, documentId: string, chunkIndex: number, content: string, tokenCount: number, page: number }>>} Chunks
 */
async function chunkDocumentPages({
  documentId,
  pages,
  chunkSizeTokens = DEFAULT_CHUNK_SIZE_TOKENS,
  chunkOverlapTokens = DEFAULT_CHUNK_OVERLAP_TOKENS,
}) {
  if (!pages || pages.length === 0) {
    return [];
  }

  // Collect all tokens with page metadata
  // Each entry: { token: number, page: number }
  const tokenPageEntries = [];

  for (const page of pages) {
    if (!page.text || page.text.trim().length === 0) continue;

    const tokens = encodeTokens(page.text);
    for (let i = 0; i < tokens.length; i++) {
      tokenPageEntries.push({
        token: tokens[i],
        page: page.page,
      });
    }
  }

  if (tokenPageEntries.length === 0) {
    return [];
  }

  const chunks = [];
  let start = 0;
  let chunkIndex = 0;

  while (start < tokenPageEntries.length) {
    const end = Math.min(start + chunkSizeTokens, tokenPageEntries.length);
    const windowTokens = tokenPageEntries.slice(start, end);
    const tokenValues = windowTokens.map((e) => e.token);

    // Decode the chunk text
    const chunkText = decodeTokens(tokenValues);

    // Skip empty chunks
    if (!chunkText || chunkText.trim().length === 0) {
      start += chunkSizeTokens - chunkOverlapTokens;
      chunkIndex++;
      continue;
    }

    // Determine the page for this chunk (use the page of the first token)
    const chunkPage = windowTokens[0] ? windowTokens[0].page : 1;

    chunks.push({
      id: createChunkId(documentId, chunkIndex),
      documentId,
      chunkIndex,
      content: chunkText,
      tokenCount: tokenValues.length,
      page: chunkPage,
    });

    chunkIndex++;

    // Move start forward by (chunkSize - overlap)
    const nextStart = start + chunkSizeTokens - chunkOverlapTokens;
    if (nextStart <= start) {
      // Prevent infinite loop if overlap >= chunkSize
      start = end;
    } else {
      start = nextStart;
    }

    // If we've reached the end, stop
    if (end >= tokenPageEntries.length) {
      break;
    }
  }

  return chunks;
}

/**
 * Chunk a single page's text.
 * @param {Object} params - Chunking parameters
 * @param {string} params.documentId - Document UUID
 * @param {number} params.page - Page number
 * @param {string} params.text - Page text
 * @param {number} [params.chunkSizeTokens=800] - Max tokens per chunk
 * @param {number} [params.chunkOverlapTokens=120] - Overlap tokens
 * @returns {Promise<Array>} Chunks for this page
 */
async function chunkPageText({
  documentId,
  page,
  text,
  chunkSizeTokens = DEFAULT_CHUNK_SIZE_TOKENS,
  chunkOverlapTokens = DEFAULT_CHUNK_OVERLAP_TOKENS,
}) {
  if (!text || text.trim().length === 0) {
    return [];
  }

  return chunkDocumentPages({
    documentId,
    pages: [{ page, text }],
    chunkSizeTokens,
    chunkOverlapTokens,
  });
}

module.exports = {
  chunkDocumentPages,
  chunkPageText,
  countTokens,
  encodeTokens,
  decodeTokens,
  createChunkId,
  DEFAULT_CHUNK_SIZE_TOKENS,
  DEFAULT_CHUNK_OVERLAP_TOKENS,
};
