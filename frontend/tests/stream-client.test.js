/**
 * Dependency-free tests (node --test) for the SSE incremental parser.
 * Verifies events split across network chunks, partial lines, CRLF, multi-line
 * data, heartbeat comments, and flush of a final unterminated event.
 *
 * The real module is ESM; we import it via a data: URL so no build step or
 * package-type changes are needed.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function loadModule() {
  const file = path.join(process.cwd(), "src/lib/stream-client.js");
  const src = fs.readFileSync(file, "utf8");
  const url = "data:text/javascript;base64," + Buffer.from(src).toString("base64");
  return import(url);
}

test("SSE parser handles complete and split events", async () => {
  const { createSSEParser } = await loadModule();

  const parser = createSSEParser();

  // Entire event in one chunk.
  const ev1 = parser.push('event: token\ndata: {"text":"hello"}\n\n');
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].event, "token");
  assert.deepEqual(ev1[0].data, { text: "hello" });

  // Event split across chunks: event name, partial data, then the rest.
  const p2 = createSSEParser();
  assert.deepEqual(p2.push("event: token\ndata: {\"tex"), []);
  assert.deepEqual(p2.push("t\":\"wo"), []);
  const doneEvt = p2.push("rld\"}\n\n");
  assert.equal(doneEvt.length, 1);
  assert.equal(doneEvt[0].event, "token");
  assert.deepEqual(doneEvt[0].data, { text: "world" });

  // Split mid-event, including across the blank-line terminator.
  const p2b = createSSEParser();
  p2b.push('event: sources\ndata: {"sources":[{"citationId":');
  assert.deepEqual(p2b.push('"[S1]"}]}'), []);
  const p2c = p2b.push("\n\n");
  assert.equal(p2c.length, 1);
  assert.equal(p2c[0].event, "sources");
  assert.deepEqual(p2c[0].data, { sources: [{ citationId: "[S1]" }] });
});

test("SSE parser handles CRLF, multi-line data, and heartbeats", async () => {
  const { createSSEParser } = await loadModule();

  // CRLF line endings, single-line JSON data.
  const p3 = createSSEParser();
  const crlf = p3.push('event: token\r\ndata: {"a":1}\r\n\r\n');
  assert.equal(crlf.length, 1);
  assert.equal(crlf[0].event, "token");
  assert.deepEqual(crlf[0].data, { a: 1 });

  // Multi-line data is joined with "\n" (pretty-printed JSON split across lines).
  const p3b = createSSEParser();
  const multi = p3b.push('event: token\ndata: {\ndata: "a": 1\ndata: }\n\n');
  assert.equal(multi.length, 1);
  assert.deepEqual(multi[0].data, { a: 1 });

  // Heartbeat/comment lines produce no events.
  const p4 = createSSEParser();
  assert.equal(p4.push(": ping\n\n").length, 0);

  // A lone comment mid-stream doesn't break the following event.
  const p4b = createSSEParser();
  const mixed = p4b.push(":heartbeat\nevent: token\ndata: {\"x\":1}\n\n");
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].event, "token");
});

test("SSE parser handles multiple events and default message event", async () => {
  const { createSSEParser } = await loadModule();

  const p5 = createSSEParser();
  const multi = p5.push("event: a\ndata: 1\n\nevent: b\ndata: 2\n\n");
  assert.equal(multi.length, 2);
  assert.equal(multi[0].event, "a");
  assert.equal(multi[1].event, "b");

  // Data-only event defaults to "message".
  const p7 = createSSEParser();
  const msg = p7.push('data: {"x":1}\n\n');
  assert.equal(msg.length, 1);
  assert.equal(msg[0].event, "message");
});

test("SSE parser flushes a final unterminated event", async () => {
  const { createSSEParser } = await loadModule();

  const p6 = createSSEParser();
  p6.push("event: done\ndata: {\"persisted\":true}");
  const flushed = p6.finish();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].event, "done");
  assert.deepEqual(flushed[0].data, { persisted: true });
});