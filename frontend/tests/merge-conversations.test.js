/**
 * Dependency-free tests (node --test) for pure conversation-list merging.
 * Verifies dedupe by id, preservation of order, and appending older pages.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function loadModule() {
  const file = path.join(process.cwd(), "src/lib/merge-conversations.js");
  const src = fs.readFileSync(file, "utf8");
  const url = "data:text/javascript;base64," + Buffer.from(src).toString("base64");
  return import(url);
}

test("mergeConversations dedupes by id and appends incoming", async () => {
  const { mergeConversations } = await loadModule();

  const prev = [
    { id: "c2", title: "newer" },
    { id: "c1", title: "older" },
  ];
  const incoming = [
    { id: "c1", title: "older" }, // duplicate, should be ignored
    { id: "c3", title: "even older" },
  ];

  const merged = mergeConversations(prev, incoming);
  assert.deepEqual(
    merged.map((c) => c.id),
    ["c2", "c1", "c3"]
  );
  // Existing entry's object is preserved (not overwritten by duplicate).
  assert.equal(merged[1].title, "older");
});

test("mergeConversations handles empty/undefined inputs", async () => {
  const { mergeConversations } = await loadModule();

  assert.deepEqual(mergeConversations([], [{ id: "a" }]), [{ id: "a" }]);
  assert.deepEqual(mergeConversations(undefined, [{ id: "b" }]), [{ id: "b" }]);
  assert.deepEqual(mergeConversations([{ id: "a" }], []), [{ id: "a" }]);
  assert.deepEqual(mergeConversations(null, null), []);
});

test("mergeConversations preserves first-seen ordering when reloaded", async () => {
  const { mergeConversations } = await loadModule();

  const page1 = [{ id: "x", title: "X" }, { id: "y", title: "Y" }];
  const page2 = [{ id: "z", title: "Z" }];
  const merged = mergeConversations(page1, page2);
  assert.deepEqual(
    merged.map((c) => c.id),
    ["x", "y", "z"]
  );
  // Re-merging the same data is idempotent.
  assert.equal(mergeConversations(merged, page2).length, 3);
});