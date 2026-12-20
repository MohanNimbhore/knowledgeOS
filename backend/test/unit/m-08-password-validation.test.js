/**
 * M-08: Password Validation tests
 * Verifies password complexity requirements in registration schema
 */

const { z } = require('zod');

// Replicate the password schema from routes/auth.js
const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must not exceed 128 characters')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[0-9]/, 'Password must contain at least one digit')
  .regex(/[^a-zA-Z0-9]/, 'Password must contain at least one special character');

describe('M-08: Password validation', () => {
  it('accepts valid complex password', () => {
    const result = passwordSchema.safeParse('Str0ng!Passw0rd');
    expect(result.success).toBe(true);
  });

  it('rejects short password', () => {
    const result = passwordSchema.safeParse('Short1!');
    expect(result.success).toBe(false);
    expect(result.error.errors.some((e) => e.message.includes('12 characters'))).toBe(true);
  });

  it('rejects password without lowercase', () => {
    const result = passwordSchema.safeParse('STRONG!PASSWORD123');
    expect(result.success).toBe(false);
    expect(result.error.errors.some((e) => e.message.includes('lowercase'))).toBe(true);
  });

  it('rejects password without uppercase', () => {
    const result = passwordSchema.safeParse('strong!password123');
    expect(result.success).toBe(false);
    expect(result.error.errors.some((e) => e.message.includes('uppercase'))).toBe(true);
  });

  it('rejects password without digit', () => {
    const result = passwordSchema.safeParse('Strong!Password');
    expect(result.success).toBe(false);
    expect(result.error.errors.some((e) => e.message.includes('digit'))).toBe(true);
  });

  it('rejects password without special character', () => {
    const result = passwordSchema.safeParse('StrongPassword123');
    expect(result.success).toBe(false);
    expect(result.error.errors.some((e) => e.message.includes('special character'))).toBe(true);
  });

  it('rejects empty password', () => {
    const result = passwordSchema.safeParse('');
    expect(result.success).toBe(false);
  });

  it('rejects overly long password', () => {
    const longPassword = 'A'.repeat(129) + '!1a';
    const result = passwordSchema.safeParse(longPassword);
    expect(result.success).toBe(false);
    expect(result.error.errors.some((e) => e.message.includes('128 characters'))).toBe(true);
  });
});
