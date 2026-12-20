/**
 * M-04: CSRF Protection tests
 * Verifies double-submit cookie CSRF protection for state-changing methods
 */

const csrf = require('../../src/middleware/csrf');
const { AppError } = require('../../src/middleware/errorHandler');

describe('M-04: CSRF protection', () => {
  it('generates a CSRF token when no cookie is present', () => {
    const req = { method: 'POST', cookies: {}, headers: {} };
    const res = {
      cookie: jest.fn(),
    };
    const next = jest.fn();

    csrf.csrfProtection()(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.cookie).toHaveBeenCalledWith(
      'XSRF-TOKEN',
      expect.any(String),
      expect.objectContaining({ httpOnly: false, path: '/' })
    );
  });

  it('rejects state-changing request without CSRF header when cookie exists', () => {
    const req = {
      method: 'POST',
      cookies: { 'XSRF-TOKEN': 'existing-token' },
      headers: {},
    };
    const res = {};
    const next = jest.fn();

    csrf.csrfProtection()(req, res, next);

    expect(next).toHaveBeenCalled();
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('CSRF_TOKEN_MISSING');
  });

  it('rejects state-changing request with mismatched CSRF token', () => {
    const req = {
      method: 'POST',
      cookies: { 'XSRF-TOKEN': 'cookie-token' },
      headers: { 'x-xsrf-token': 'different-token' },
    };
    const res = {};
    const next = jest.fn();

    csrf.csrfProtection()(req, res, next);

    expect(next).toHaveBeenCalled();
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('CSRF_TOKEN_MISMATCH');
  });

  it('allows state-changing request with matching CSRF token', () => {
    const req = {
      method: 'POST',
      cookies: { 'XSRF-TOKEN': 'matching-token' },
      headers: { 'x-xsrf-token': 'matching-token' },
    };
    const res = {};
    const next = jest.fn();

    csrf.csrfProtection()(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  it('does not protect safe methods (GET)', () => {
    const req = { method: 'GET', cookies: {}, headers: {} };
    const res = {};
    const next = jest.fn();

    csrf.csrfProtection()(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  it('setCsrfToken middleware sets cookie on successful response', () => {
    const req = { cookies: {} };
    const res = {
      statusCode: 200,
      cookie: jest.fn(),
      json: jest.fn(function (body) { this.body = body; return this; }),
    };
    const next = jest.fn();

    csrf.setCsrfToken(req, res, next);

    expect(next).toHaveBeenCalled();
    // json is overridden; calling it should set the cookie
    res.json({ test: true });
    expect(res.cookie).toHaveBeenCalledWith(
      'XSRF-TOKEN',
      expect.any(String),
      expect.objectContaining({ httpOnly: false, path: '/' })
    );
  });
});
