/**
 * Trigger user-authenticated ingestion for a document uploaded by the browser.
 */

export async function triggerDocumentIngestion(api, documentId) {
  const response = await api.post(`/documents/${documentId}/process`);
  return response.data.data;
}