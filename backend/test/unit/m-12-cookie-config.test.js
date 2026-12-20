/**
 * M-12: Cross-Origin Cookie Configuration tests
 * Verifies cookie configuration is consistent and secure
 */

const { getCookieOptions, getCsrfCookieOptions } = require('../../src/lib/cookieConfig');

describe('M-12: Cookie configuration', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('returns secure cookie options in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SECURE = 'true';
    process.env.COOKIE_SAMESITE = 'strict';

    const { getCookieOptions: gco } = require('../../src/lib/cookieConfig');
    const options = gco();

    expect(options.secure).toBe(true);
    expect(options.sameSite).toBe('strict');
    expect(options.httpOnly).toBe(true);
    expect(options.path).toBe('/');
    expect(options.maxAge).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('returns non-secure cookie options in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.COOKIE_SECURE = 'false';
    process.env.COOKIE_SAMESITE = 'lax';

    const { getCookieOptions: gco } = require('../../src/lib/cookieConfig');
    const options = gco();

    expect(options.secure).toBe(false);
    expect(options.sameSite).toBe('lax');
    expect(options.httpOnly).toBe(true);
  });

  it('forces lax sameSite when none is set without secure', () => {
    process.env.NODE_ENV = 'development';
    process.env.COOKIE_SECURE = 'false';
    process.env.COOKIE_SAMESITE = 'none';

    const { getCookieOptions: gco } = require('../../src/lib/cookieConfig');
    const options = gco();

    // SameSite=None requires Secure=true, so it falls back to lax
    expect(options.sameSite).toBe('lax');
  });

  it('includes domain when COOKIE_DOMAIN is set', () => {
    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SECURE = 'true';
    process.env.COOKIE_SAMESITE = 'none';
    process.env.COOKIE_DOMAIN = '.example.com';

    const { getCookieOptions: gco } = require('../../src/lib/cookieConfig');
    const options = gco();

    expect(options.domain).toBe('.example.com');
  });

  it('CSRF cookie options are non-HttpOnly', () => {
    process.env.NODE_ENV = 'development';
    process.env.COOKIE_SECURE = 'false';
    process.env.COOKIE_SAMESITE = 'lax';

    const { getCsrfCookieOptions: gcco } = require('../../src/lib/cookieConfig');
    const options = gcco();

    expect(options.httpOnly).toBe(false);
    expect(options.path).toBe('/');
    expect(options.maxAge).toBe(24 * 60 * 60 * 1000);
  });

  it('allows per-call overrides', () => {
    process.env.NODE_ENV = 'development';
    process.env.COOKIE_SECURE = 'false';
    process.env.COOKIE_SAMESITE = 'lax';

    const { getCookieOptions: gco } = require('../../src/lib/cookieConfig');
    const options = gco({ maxAge: 3600000 });

    expect(options.maxAge).toBe(3600000);
    expect(options.httpOnly).toBe(true);
  });
});
