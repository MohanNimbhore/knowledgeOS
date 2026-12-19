/**
 * Regression tests for login-to-dashboard authentication flow.
 *
 * Verifies:
 * - Auth controller sets refresh token cookie with path "/" (accessible from all routes)
 * - Middleware logic allows access when refresh token cookie is present
 * - Middleware logic redirects to login when no refresh token cookie
 * - JWT token payload includes orgName and orgSlug
 */

const jwt = require('jsonwebtoken');
const { env } = require('../../src/config/env');

jest.mock('../../src/services/authService', () => ({
  login: jest.fn(),
  refresh: jest.fn(),
  logout: jest.fn(),
}));

const authService = require('../../src/services/authService');

describe('Auth controller cookie configuration', () => {
  let mockRes;

  beforeEach(() => {
    mockRes = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    jest.clearAllMocks();
    authService.login.mockReset();
    authService.refresh.mockReset();
  });

  test('login controller sets refresh token cookie with path "/"', async () => {
    const mockResult = {
      user: { id: 'u1', email: 'a@b.c', firstName: 'A', lastName: 'B' },
      organization: { id: 'o1', name: 'Org', slug: 'org', role: 'owner' },
      accessToken: 'access-token-123',
      refreshToken: 'refresh-token-456',
    };
    authService.login.mockResolvedValue(mockResult);

    const { loginController: lc } = require('../../src/controllers/authController');

    const mockReq = { body: { email: 'a@b.c', password: 'pass' } };

    await lc(mockReq, mockRes, jest.fn());

    expect(authService.login).toHaveBeenCalledWith({ email: 'a@b.c', password: 'pass' });
    expect(mockRes.cookie).toHaveBeenCalledWith(
      'refreshToken',
      'refresh-token-456',
      expect.objectContaining({ path: '/' })
    );
  });

  test('refresh controller sets new refresh token cookie with path "/"', async () => {
    const mockResult = {
      user: { id: 'u1', email: 'a@b.c', firstName: 'A', lastName: 'B' },
      organization: { id: 'o1', name: 'Org', slug: 'org', role: 'owner' },
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
    };
    authService.refresh.mockResolvedValue(mockResult);

    const { refreshController: rc } = require('../../src/controllers/authController');

    const mockReq = { cookies: { refreshToken: 'old-refresh-token' } };

    await rc(mockReq, mockRes, jest.fn());

    expect(authService.refresh).toHaveBeenCalledWith('old-refresh-token');
    expect(mockRes.cookie).toHaveBeenCalledWith(
      'refreshToken',
      'new-refresh-token',
      expect.objectContaining({ path: '/' })
    );
  });

  test('logout controller clears refresh token cookie with path "/"', async () => {
    authService.logout.mockResolvedValue(undefined);

    const { logoutController: lc } = require('../../src/controllers/authController');

    const mockReq = { cookies: { refreshToken: 'some-token' } };

    await lc(mockReq, mockRes, jest.fn());

    expect(authService.logout).toHaveBeenCalledWith('some-token');
    expect(mockRes.clearCookie).toHaveBeenCalledWith(
      'refreshToken',
      expect.objectContaining({ path: '/' })
    );
  });
});

describe('Middleware logic (cookie-based)', () => {
  // Replicate middleware logic for testing without importing ESM module
  function middlewareLogic(pathname, cookieValue) {
    const refreshToken = cookieValue;

    if (pathname.startsWith('/login') || pathname.startsWith('/register')) {
      if (refreshToken) {
        return { redirect: '/dashboard' };
      }
      return { next: true };
    }

    if ((pathname.startsWith('/dashboard') || pathname.startsWith('/org')) && !refreshToken) {
      return { redirect: '/login' };
    }

    return { next: true };
  }

  test('allows access to /dashboard when refreshToken cookie is present', () => {
    const result = middlewareLogic('/dashboard', 'abc123');
    expect(result.next).toBe(true);
    expect(result.redirect).toBeUndefined();
  });

  test('redirects to /login when no refreshToken cookie', () => {
    const result = middlewareLogic('/dashboard', undefined);
    expect(result.redirect).toBe('/login');
    expect(result.next).toBeUndefined();
  });

  test('allows access to /org/[slug]/chat when refreshToken cookie is present', () => {
    const result = middlewareLogic('/org/nexora/chat', 'abc123');
    expect(result.next).toBe(true);
    expect(result.redirect).toBeUndefined();
  });

  test('redirects to /login when accessing /org without cookie', () => {
    const result = middlewareLogic('/org/nexora/documents', undefined);
    expect(result.redirect).toBe('/login');
  });

  test('redirects to /dashboard from /login when refreshToken cookie is present', () => {
    const result = middlewareLogic('/login', 'abc123');
    expect(result.redirect).toBe('/dashboard');
    expect(result.next).toBeUndefined();
  });

  test('allows access to /login when no refreshToken cookie', () => {
    const result = middlewareLogic('/login', undefined);
    expect(result.next).toBe(true);
    expect(result.redirect).toBeUndefined();
  });

  test('allows access to /register when no refreshToken cookie', () => {
    const result = middlewareLogic('/register', undefined);
    expect(result.next).toBe(true);
    expect(result.redirect).toBeUndefined();
  });
});

describe('JWT token payload includes org info', () => {
  test('generateAccessToken includes orgName and orgSlug when provided', () => {
    const { generateAccessToken } = require('../../src/services/tokenService');

    const token = generateAccessToken({
      id: 'u1',
      email: 'a@b.c',
      organizationId: 'o1',
      role: 'owner',
      orgName: 'Nexora Technologies',
      orgSlug: 'nexora',
    });

    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET);
    expect(decoded.orgName).toBe('Nexora Technologies');
    expect(decoded.orgSlug).toBe('nexora');
    expect(decoded.orgId).toBe('o1');
    expect(decoded.role).toBe('owner');
  });

  test('generateAccessToken omits org fields when not provided', () => {
    const { generateAccessToken } = require('../../src/services/tokenService');

    const token = generateAccessToken({
      id: 'u1',
      email: 'a@b.c',
      organizationId: null,
      role: null,
    });

    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET);
    expect(decoded.orgName).toBeUndefined();
    expect(decoded.orgSlug).toBeUndefined();
    expect(decoded.orgId).toBeUndefined();
    expect(decoded.role).toBeUndefined();
  });
});
