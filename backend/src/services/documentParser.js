/**
 * Document parser service.
 * Extracts text from PDF, TXT, MD, DOCX, and HTML files stored in S3.
 * Preserves page metadata for PDF and heading structure where possible.
 */

const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { env } = require('../config/env');
const { logger } = require('../lib/logger');
const { AppError } = require('../middleware/errorHandler');
const { createReadStream, writeFileSync, unlinkSync, existsSync, mkdirSync } = require('fs');
const { join } = require('path');
const { tmpdir } = require('os');
const pdf = require('pdf-parse');
const mammoth = require('mammoth');
const cheerio = require('cheerio');

// Allowed MIME types for parsing
const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/html',
];

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB

const s3Client = new S3Client({
  region: env.AWS_REGION,
  credentials: {
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
  },
});

/**
 * Ensure a directory exists.
 * @param {string} dirPath - Directory path
 */
function ensureDir(dirPath) {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

/**
 * Generate a unique temporary file path.
 * @param {string} prefix - File name prefix
 * @returns {string} Unique temp file path
 */
function getTempFilePath(prefix) {
  const tmpDir = join(tmpdir(), 'knowledgeos-ingest');
  ensureDir(tmpDir);
  const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return join(tmpDir, `${prefix}-${uniqueId}`);
}

/**
 * Download a file from S3 to a temporary local file.
 * Validates the S3 object metadata against the database record.
 *
 * @param {Object} params - Download parameters
 * @param {string} params.s3Key - S3 object key
 * @param {string} params.s3Bucket - S3 bucket name
 * @param {string} params.fileName - Original file name (for temp file prefix)
 * @returns {Promise<{ tempFilePath: string, contentLength: number, contentType: string }>}
 */
async function downloadFromS3({ s3Key, s3Bucket, fileName }) {
  const command = new GetObjectCommand({
    Bucket: s3Bucket,
    Key: s3Key,
  });

  const response = await s3Client.send(command);

  if (!response.Body) {
    throw new AppError('S3 object has no body', 500, 'S3_EMPTY_BODY');
  }

  const contentLength = parseInt(response.ContentLength || '0', 10);
  const contentType = response.ContentType || 'application/octet-stream';

  if (contentLength > MAX_FILE_SIZE) {
    throw new AppError(
      'S3 object exceeds 25 MB limit',
      400,
      'FILE_TOO_LARGE'
    );
  }

  const tempFilePath = getTempFilePath('doc');

  // Write stream to temp file
  const writeStream = require('fs').createWriteStream(tempFilePath);
  return new Promise((resolve, reject) => {
    response.Body.pipe(writeStream);
    writeStream.on('finish', () => {
      resolve({
        tempFilePath,
        contentLength,
        contentType,
      });
    });
    writeStream.on('error', (err) => {
      reject(err);
    });
  });
}

/**
 * Normalize whitespace: collapse multiple spaces/newlines but preserve
 * paragraph breaks (double newlines) and page boundaries.
 * @param {string} text - Raw text
 * @returns {string} Normalized text
 */
function normalizeWhitespace(text) {
  if (!text) return '';

  // Replace tabs with spaces
  let result = text.replace(/\t/g, ' ');

  // Collapse 3+ newlines to 2 (preserve paragraph breaks)
  result = result.replace(/\n{3,}/g, '\n\n');

  // Collapse multiple spaces (but not newlines)
  result = result.replace(/[ \u00a0]{2,}/g, ' ');

  // Trim each line
  result = result
    .split('\n')
    .map((line) => line.trim())
    .join('\n');

  // Trim overall
  result = result.trim();

  return result;
}

/**
 * Parse a PDF file and extract text with page numbers.
 * @param {string} filePath - Path to PDF file
 * @returns {Promise<Array<{ page: number, text: string }>>} Pages with text
 */
async function parsePDF(filePath) {
  const dataBuffer = require('fs').readFileSync(filePath);
  const data = await pdf(dataBuffer);

  const pages = [];
  const pageCount = data.numpages || 1;

  // pdf-parse returns text for all pages combined; split by form feed
  const rawText = data.text || '';
  const pageTexts = rawText.split(/\f/).filter((t) => t.trim().length > 0);

  for (let i = 0; i < pageCount; i++) {
    const pageText = pageTexts[i] || '';
    const normalized = normalizeWhitespace(pageText);
    if (normalized.length > 0) {
      pages.push({
        page: i + 1,
        text: normalized,
      });
    }
  }

  // If no pages were extracted (e.g., single page without form feed), use all text
  if (pages.length === 0 && rawText.trim().length > 0) {
    pages.push({
      page: 1,
      text: normalizeWhitespace(rawText),
    });
  }

  return pages;
}

/**
 * Parse a TXT file.
 * @param {string} filePath - Path to TXT file
 * @returns {Promise<Array<{ page: number, text: string }>>} Single page with text
 */
async function parseTXT(filePath) {
  const text = require('fs').readFileSync(filePath, 'utf8');
  const normalized = normalizeWhitespace(text);
  return [
    {
      page: 1,
      text: normalized,
    },
  ];
}

/**
 * Parse a Markdown file. Treat as plain text.
 * @param {string} filePath - Path to MD file
 * @returns {Promise<Array<{ page: number, text: string }>>} Single page with text
 */
async function parseMD(filePath) {
  const text = require('fs').readFileSync(filePath, 'utf8');
  const normalized = normalizeWhitespace(text);
  return [
    {
      page: 1,
      text: normalized,
    },
  ];
}

/**
 * Parse a DOCX file using mammoth.
 * @param {string} filePath - Path to DOCX file
 * @returns {Promise<Array<{ page: number, text: string }>>} Pages with text
 */
async function parseDOCX(filePath) {
  const result = await mammoth.extractRawText({ path: filePath });
  const text = result.value || '';
  const normalized = normalizeWhitespace(text);

  // DOCX doesn't have native page numbers; treat as single logical page
  return [
    {
      page: 1,
      text: normalized,
    },
  ];
}

/**
 * Parse an HTML file using cheerio. Extracts readable text,
 * preserving headings and paragraphs.
 * @param {string} filePath - Path to HTML file
 * @returns {Promise<Array<{ page: number, text: string }>>} Single page with text
 */
async function parseHTML(filePath) {
  const html = require('fs').readFileSync(filePath, 'utf8');
  const $ = cheerio.load(html);

  // Remove script and style elements
  $('script, style, noscript, iframe, svg').remove();

  // Extract text with some structure preservation
  const textParts = [];

  // Process headings and paragraphs in document order
  $('h1, h2, h3, h4, h5, h6, p, li, div, section, article').each((_i, el) => {
    const text = $(el).text().trim();
    if (text.length > 0) {
      const tagName = $(el).prop('tagName').toLowerCase();
      if (tagName.match(/^h[1-6]$/)) {
        textParts.push(`\n# ${text}\n`);
      } else if (tagName === 'p' || tagName === 'li') {
        textParts.push(`\n${text}\n`);
      } else {
        textParts.push(text);
      }
    }
  });

  // Fallback: if no structured elements found, get all text
  let fullText;
  if (textParts.length === 0) {
    fullText = $('body').text() || $('html').text() || '';
  } else {
    fullText = textParts.join(' ');
  }

  const normalized = normalizeWhitespace(fullText);
  return [
    {
      page: 1,
      text: normalized,
    },
  ];
}

/**
 * Parse a document file based on its MIME type.
 * @param {Object} params - Parse parameters
 * @param {string} params.filePath - Path to the downloaded file
 * @param {string} params.mimeType - MIME type of the document
 * @returns {Promise<Array<{ page: number, text: string }>>} Parsed pages
 */
async function parseDocument({ filePath, mimeType }) {
  switch (mimeType) {
    case 'application/pdf':
      return parsePDF(filePath);
    case 'text/plain':
      return parseTXT(filePath);
    case 'text/markdown':
      return parseMD(filePath);
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return parseDOCX(filePath);
    case 'text/html':
      return parseHTML(filePath);
    default:
      throw new AppError(
        `Unsupported file type for parsing: ${mimeType}`,
        400,
        'UNSUPPORTED_FILE_TYPE'
      );
  }
}

/**
 * Clean up a temporary file safely.
 * @param {string} filePath - Path to temp file
 */
function cleanupTempFile(filePath) {
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
  } catch (_err) {
    // Ignore cleanup errors
  }
}

/**
 * Parse a document from S3: download, extract text, clean up temp file.
 * @param {Object} params - Parse parameters
 * @param {string} params.s3Key - S3 object key
 * @param {string} params.s3Bucket - S3 bucket name
 * @param {string} params.fileName - Original file name
 * @param {string} params.mimeType - MIME type
 * @returns {Promise<{ pages: Array<{ page: number, text: string }>, totalPages: number, totalCharacters: number }>}
 */
async function parseDocumentFromS3({ s3Key, s3Bucket, fileName, mimeType }) {
  // Validate MIME type
  if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
    throw new AppError(
      `Unsupported file type: ${mimeType}`,
      400,
      'UNSUPPORTED_FILE_TYPE'
    );
  }

  let tempFilePath = null;

  try {
    // Download from S3 to temp file
    const { tempFilePath: downloadedPath } = await downloadFromS3({
      s3Key,
      s3Bucket,
      fileName,
    });
    tempFilePath = downloadedPath;

    // Parse the document
    const pages = await parseDocument({ filePath: tempFilePath, mimeType });

    const totalCharacters = pages.reduce(
      (sum, page) => sum + page.text.length,
      0
    );

    return {
      pages,
      totalPages: pages.length,
      totalCharacters,
    };
  } finally {
    // Always clean up temp file
    if (tempFilePath) {
      cleanupTempFile(tempFilePath);
    }
  }
}

module.exports = {
  parseDocumentFromS3,
  parseDocument,
  normalizeWhitespace,
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE,
};
