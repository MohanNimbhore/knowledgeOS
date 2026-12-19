import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildS3UploadHeaders,
  uploadFileToS3,
} from '../src/lib/upload-to-s3.mjs';

class MockXMLHttpRequest {
  constructor() {
    this.headers = Object.create(null);
    this.upload = { onprogress: null };
    this.status = 0;
    this.sentBody = undefined;
    this.openArgs = null;
    this.setRequestHeader = (name, value) => {
      this.headers[name] = value;
    };
    this.open = (method, url, async) => {
      this.openArgs = { method, url, async };
    };
    this.send = (body) => {
      this.sentBody = body;
    };
    this.abort = () => {
      this.onabort?.();
    };
  }
}

function installMockXhr(t) {
  const original = global.XMLHttpRequest;
  const requests = [];

  global.XMLHttpRequest = class extends MockXMLHttpRequest {
    constructor() {
      super();
      requests.push(this);
    }
  };

  t.after(() => {
    global.XMLHttpRequest = original;
  });

  return requests;
}

function makeFile() {
  return new File(['hello'], 'test.pdf', { type: 'application/pdf' });
}

function makeUploadFields(file) {
  return {
    key: 'uploads/org/doc/test.pdf',
    'Content-Type': file.type,
    'x-amz-server-side-encryption': 'AES256',
  };
}

test('uses PUT with the raw File, matching Content-Type, and SSE headers without FormData or Authorization', async (t) => {
  const requests = installMockXhr(t);
  const file = makeFile();
  const uploadUrl = 'https://bucket.s3.us-east-1.amazonaws.com/uploads/org/doc/test.pdf?X-Amz-Signature=test';
  const headers = buildS3UploadHeaders({ file, uploadFields: makeUploadFields(file) });

  const promise = uploadFileToS3({ file, uploadUrl, headers, onProgress: () => {} });
  const xhr = requests[0];

  assert.equal(xhr.openArgs.method, 'PUT');
  assert.equal(xhr.openArgs.url, uploadUrl);
  assert.equal(xhr.sentBody, file);
  assert.equal(xhr.sentBody instanceof FormData, false);
  assert.equal(xhr.headers['Content-Type'], file.type);
  assert.equal(xhr.headers['x-amz-server-side-encryption'], 'AES256');
  assert.equal(xhr.headers.Authorization, undefined);

  xhr.status = 200;
  xhr.onload();
  await promise;
});

test('reports upload progress and ignores events without a computable length', async (t) => {
  const requests = installMockXhr(t);
  const file = makeFile();
  const uploadUrl = 'https://bucket.s3.us-east-1.amazonaws.com/test.pdf';
  const headers = buildS3UploadHeaders({ file, uploadFields: makeUploadFields(file) });
  const progress = [];

  const promise = uploadFileToS3({
    file,
    uploadUrl,
    headers,
    onProgress: (value) => progress.push(value),
  });
  const xhr = requests[0];

  xhr.upload.onprogress({ lengthComputable: false, loaded: 0, total: 0 });
  xhr.upload.onprogress({ lengthComputable: true, loaded: 25, total: 100 });
  xhr.upload.onprogress({ lengthComputable: true, loaded: 50, total: 100 });

  xhr.status = 200;
  xhr.onload();
  await promise;

  assert.deepEqual(progress, [25, 50]);
});

test('rejects when S3 returns a non-2xx status', async (t) => {
  const requests = installMockXhr(t);
  const file = makeFile();
  const uploadUrl = 'https://bucket.s3.us-east-1.amazonaws.com/test.pdf';
  const headers = buildS3UploadHeaders({ file, uploadFields: makeUploadFields(file) });

  const promise = uploadFileToS3({ file, uploadUrl, headers });
  const xhr = requests[0];

  xhr.status = 403;
  xhr.onload();

  await assert.rejects(promise, /S3 upload failed with status 403/);
});

test('rejects on network errors', async (t) => {
  const requests = installMockXhr(t);
  const file = makeFile();
  const uploadUrl = 'https://bucket.s3.us-east-1.amazonaws.com/test.pdf';
  const headers = buildS3UploadHeaders({ file, uploadFields: makeUploadFields(file) });

  const promise = uploadFileToS3({ file, uploadUrl, headers });
  const xhr = requests[0];

  xhr.onerror();

  await assert.rejects(promise, /S3 upload failed/);
});

test('rejects when the upload is aborted', async (t) => {
  const requests = installMockXhr(t);
  const file = makeFile();
  const uploadUrl = 'https://bucket.s3.us-east-1.amazonaws.com/test.pdf';
  const headers = buildS3UploadHeaders({ file, uploadFields: makeUploadFields(file) });

  const promise = uploadFileToS3({ file, uploadUrl, headers });
  const xhr = requests[0];

  xhr.abort();

  await assert.rejects(promise, /cancelled/i);
});

test('buildS3UploadHeaders rejects missing or mismatched Content-Type', () => {
  const file = makeFile();

  assert.throws(
    () => buildS3UploadHeaders({ file, uploadFields: { key: 'uploads/test.pdf' } }),
    /Missing Content-Type/
  );

  assert.throws(
    () =>
      buildS3UploadHeaders({
        file,
        uploadFields: { key: 'uploads/test.pdf', 'Content-Type': 'text/plain' },
      }),
    /does not match/
  );
});