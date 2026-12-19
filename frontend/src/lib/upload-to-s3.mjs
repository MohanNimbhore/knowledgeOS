/**
 * Direct S3 upload helpers for presigned PUT URLs.
 */

export function buildS3UploadHeaders({ file, uploadFields }) {
  const contentType = uploadFields?.["Content-Type"];

  if (!contentType) {
    throw new Error("Missing Content-Type in upload response");
  }

  if (contentType !== file.type) {
    throw new Error("Upload Content-Type does not match the file MIME type");
  }

  const headers = { "Content-Type": contentType };

  const serverSideEncryption =
    uploadFields?.["x-amz-server-side-encryption"] ||
    uploadFields?.serverSideEncryption;

  if (serverSideEncryption) {
    headers["x-amz-server-side-encryption"] = serverSideEncryption;
  }

  return headers;
}

export function uploadFileToS3({ file, uploadUrl, headers, onProgress }) {
  return new Promise((resolve, reject) => {
    if (typeof XMLHttpRequest === "undefined") {
      reject(new Error("XMLHttpRequest is not available"));
      return;
    }

    const xhr = new XMLHttpRequest();
    let settled = false;

    const fail = (message) => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    };

    xhr.open("PUT", uploadUrl, true);

    Object.entries(headers || {}).forEach(([name, value]) => {
      if (value !== undefined && value !== null) {
        xhr.setRequestHeader(name, value);
      }
    });

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      if (typeof onProgress === "function") {
        const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress(percent);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        settled = true;
        resolve();
      } else {
        fail(`S3 upload failed with status ${xhr.status}`);
      }
    };

    xhr.onerror = () => fail("S3 upload failed");
    xhr.ontimeout = () => fail("S3 upload timed out");
    xhr.onabort = () => fail("S3 upload cancelled");

    try {
      xhr.send(file);
    } catch (err) {
      fail(err.message || "S3 upload failed");
    }
  });
}