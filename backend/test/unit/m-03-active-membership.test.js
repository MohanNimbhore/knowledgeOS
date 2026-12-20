/**
 * M-03: Active Membership Filtering tests
 * Verifies getMembers filters by status='active'
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
}));

const { query } = require('../../src/config/db');
const { getMembers } = require('../../src/models/organization');

describe('M-03: Active membership filtering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('includes status = active filter in SQL query', async () => {
    query.mockResolvedValue({ rows: [] });

    await getMembers('org-1');

    const sql = query.mock.calls[0][0];
    expect(sql).toContain("om.status = 'active'");
  });

  it('passes organization ID as parameter', async () => {
    query.mockResolvedValue({ rows: [] });

    await getMembers('org-1');

    const params = query.mock.calls[0][1];
    expect(params).toContain('org-1');
  });
});
