/**
 * Pure conversation-list merge helper (extracted for testability).
 *
 * The conversations endpoint returns newest-first and keyset pagination walks
 * backwards (each page is older than the previous). So an initial (reset) load
 * replaces the list, while a "load more" page appends new (older) items at the
 * end without duplicating ids. Updates (e.g. rename) are handled by callers
 * mapping over the existing list; this merge is id-safe and order-preserving.
 *
 * @param {Array<{id: string}>} prev
 * @param {Array<{id: string}>} incoming
 * @returns {Array<Object>} Merged list, prev order preserved, new ids appended.
 */
export function mergeConversations(prev, incoming) {
  const existing = new Set((prev || []).map((c) => c && c.id).filter(Boolean));
  const combined = Array.isArray(prev) ? [...prev] : [];
  for (const c of incoming || []) {
    if (c && c.id && !existing.has(c.id)) {
      combined.push(c);
      existing.add(c.id);
    }
  }
  return combined;
}

export default mergeConversations;