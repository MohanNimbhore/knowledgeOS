/**
 * Email service for sending verification emails.
 * Supports a configurable SMTP transport or a no-op fallback for
 * development/testing environments without a configured email provider.
 */

let nodemailer;
try {
  nodemailer = require('nodemailer');
} catch (_err) {
  nodemailer = null;
}
const { env } = require('../config/env');
const { logger } = require('../lib/logger');

let transporter = null;

function initTransporter() {
  if (!env.SMTP_HOST || !env.SMTP_PORT) {
    logger.warn('Email transport not configured: SMTP_HOST/SMTP_PORT missing. Email verification will not send real emails.');
    return false;
  }

  try {
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: parseInt(env.SMTP_PORT, 10),
      secure: env.SMTP_SECURE === 'true',
      auth: env.SMTP_USER && env.SMTP_PASS
        ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
        : undefined,
    });
    return true;
  } catch (err) {
    logger.error('Failed to initialize email transport', { error: err.message });
    transporter = null;
    return false;
  }
}

initTransporter();

/**
 * Send an email verification email.
 * @param {string} to - Recipient email address
 * @param {string} token - Verification token
 * @param {string} verificationUrl - Base URL for verification link
 * @returns {Promise<{sent: boolean, messageId?: string, error?: string}>}
 */
async function sendVerificationEmail(to, token, verificationUrl) {
  const verificationLink = `${verificationUrl.replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(token)}`;

  const html = `
    <h2>Verify your email address</h2>
    <p>Click the button below to verify your email address:</p>
    <a href="${verificationLink}" style="background:#2563eb;color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:6px;display:inline-block;">Verify Email</a>
    <p>This link will expire in 24 hours.</p>
    <p>If you did not sign up for KnowledgeOS, you can safely ignore this email.</p>
  `;

  const text = `
    Verify your email address

    Visit the following link to verify your email address:
    ${verificationLink}

    This link will expire in 24 hours.
    If you did not sign up for KnowledgeOS, you can safely ignore this email.
  `;

  if (!transporter) {
    logger.info('Email transport not available. Verification email would be sent to:', {
      to,
      token,
      verificationLink,
    });
    return { sent: false, error: 'Email transport not configured' };
  }

  try {
    const info = await transporter.sendMail({
      from: env.SMTP_FROM || 'noreply@knowledgeos.local',
      to,
      subject: 'Verify your email address - KnowledgeOS',
      text,
      html,
    });
    logger.info('Verification email sent', { to, messageId: info.messageId });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    logger.error('Failed to send verification email', { to, error: err.message });
    return { sent: false, error: err.message };
  }
}

module.exports = {
  sendVerificationEmail,
  initTransporter,
};
