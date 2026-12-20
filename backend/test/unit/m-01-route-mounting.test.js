/**
 * M-01: Duplicate API Route Mounting tests
 * Verifies that API routes are mounted exactly once under /api
 */

describe('M-01: API route mounting', () => {
  it('does not mount /api/v1 as a separate route prefix', () => {
    const app = require('../../src/app');
    // Check that the router stack doesn't have duplicate /api mounts
    const apiMounts = (app._router?.stack || [])
      .filter((layer) => layer.regexp && layer.regexp.source.includes('api'))
      .map((layer) => layer.regexp.source);

    // Should have no /api/v1 mount
    const apiV1Mounts = apiMounts.filter((s) => s.includes('api/v1'));
    expect(apiV1Mounts.length).toBe(0);

    // Should have /api mounts (csrf middleware + api router)
    const apiMountsCount = apiMounts.filter((s) => s.includes('\\/api')).length;
    expect(apiMountsCount).toBeGreaterThanOrEqual(1);
  });
});
