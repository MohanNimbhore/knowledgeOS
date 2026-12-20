/**
 * M-06: Document Lookup Tenant Isolation tests
 * Verifies getDocumentByIdAnyOrganization enforces org scoping
 */

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
}));

const { query } = require('../../src/config/db');
const { getDocumentByIdAnyOrganization } = require('../../src/models/document');

describe('M-06: Document lookup tenant isolation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('requires organizationId parameter', async () => {
    query.mockResolvedValue({ rows: [] });

    await getDocumentByIdAnyOrganization('doc-1', 'org-1');

    const sql = query.mock.calls[0][0];
    expect(sql).toContain('organization_id = $2');
    expect(sql).toContain('AND deleted_at IS NULL');
  });

  it('passes both document ID and organization ID as parameters', async () => {
    query.mockResolvedValue({ rows: [] });

    await getDocumentByIdAnyOrganization('doc-1', 'org-1');

    const params = query.mock.calls[0][1];
    expect(params).toEqual(['doc-1', 'org-1']);
  });

  it('returns null when document not found in organization', async () => {
    query.mockResolvedValue({ rows: [] });

    const result = await getDocumentByIdAnyOrganization('doc-1', 'org-1');
    expect(result).toBeNull();
  });

  it('returns document when found in correct organization', async () => {
    const doc = { id: 'doc-1', organization_id: 'org-1', title: 'Test' };
    query.mockResolvedValue({ rows: [doc] });

    const result = await getDocumentByIdAnyOrganization('doc-1', 'org-1');
    expect(result).toEqual(doc);
  });
});
