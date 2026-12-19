import test from 'node:test';
import assert from 'node:assert/strict';

import { triggerDocumentIngestion } from '../src/lib/trigger-ingestion.mjs';

test('triggers the user-authenticated process endpoint without internal headers', async () => {
  const calls = [];
  const api = {
    post: async (path, body, config) => {
      calls.push({ path, body, config });
      return {
        data: {
          data: {
            documentId: 'doc-1',
            status: 'processing',
            jobId: 'job-1',
          },
        },
      };
    },
  };

  const result = await triggerDocumentIngestion(api, 'doc-1');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/documents/doc-1/process');
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].config, undefined);
  assert.equal(result.status, 'processing');
  assert.ok(!calls[0].path.endsWith('/documents/processing'));
});