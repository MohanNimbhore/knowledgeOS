/**
 * SSE streaming client for POST /api/chat/stream (M4.3 contract).
 *
 * Uses fetch() with a ReadableStream (EventSource cannot issue POST bodies and
 * does not expose the request body/status we need). The parser is incremental
 * and survives events split across network chunks, partial lines, multi-line
 * data, CRLF, and heartbeat comments. Authentication uses the in-memory token
 * (never localStorage). The caller receives an AbortController to stop generation.
 */

const rawUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const API_URL = rawUrl.replace(/\/+$/, "") + (rawUrl.replace(/\/+$/, "").endsWith("/api") ? "" : "/api");

/**
 * Get the in-memory access token (memory only, never localStorage).
 * @returns {string|null}
 */
function getToken() {
  if (typeof window === "undefined") return null;
  return window.knowledgeosToken || null;
}

/**
 * A tiny incremental SSE parser. Feed it text chunks; it emits completed
 * { event, data } objects. Handles:
 * - events split across chunks (partial line buffering)
 * - CRLF / LF line endings
 * - multi-line data fields (joined with "\n")
 * - comment/heartbeat lines starting with ":"
 * - a final event with no trailing blank line (flushed on finish)
 */
export function createSSEParser() {
  let buffer = "";
  let currentEvent = "";
  let currentData = [];

  function dispatch() {
    if (currentData.length === 0) {
      currentEvent = "";
      return null;
    }
    const data = currentData.join("\n");
    const event = currentEvent || "message";
    currentEvent = "";
    currentData = [];
    try {
      return { event, data: JSON.parse(data) };
    } catch (_err) {
      // Not JSON; surface raw string so callers can still react.
      return { event, data };
    }
  }

  return {
    /**
     * Feed a text chunk and return any newly parsed events.
     * @param {string} chunk
     * @returns {Array<{event: string, data: any}>}
     */
    push(chunk) {
      if (!chunk) return [];
      buffer += chunk;
      const events = [];

      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        // Strip trailing carriage return for CRLF.
        if (line.endsWith("\r")) line = line.slice(0, -1);

        if (line === "") {
          const evt = dispatch();
          if (evt) events.push(evt);
          continue;
        }
        if (line.startsWith(":")) {
          // Comment / heartbeat — ignore.
          continue;
        }
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        // Per SSE spec, a single leading space is removed from the value.
        if (value.startsWith(" ")) value = value.slice(1);

        if (field === "event") currentEvent = value;
        else if (field === "data") currentData.push(value);
        // Ignore "id", "retry", and unknown fields.
      }
      return events;
    },
    /**
     * Flush any trailing buffered data (final event without a blank line).
     * @returns {Array<{event: string, data: any}>}
     */
    finish() {
      const events = [];
      if (buffer.length > 0) {
        let line = buffer;
        buffer = "";
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line !== "") {
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          let value = colon === -1 ? "" : line.slice(colon + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "event") currentEvent = value;
          else if (field === "data") currentData.push(value);
        }
      }
      const evt = dispatch();
      if (evt) events.push(evt);
      return events;
    },
  };
}

/**
 * Normalize a streaming/network error into a safe message.
 * @param {unknown} err
 * @returns {{message: string, code?: string, status?: number}}
 */
export function normalizeStreamError(err) {
  if (!err) return { message: "Stream failed. Please try again." };
  if (err.name === "AbortError" || err?.code === "ABORT_ERR") {
    return { message: "Request aborted.", code: "ABORTED" };
  }
  const response = err?.response;
  const status = response?.status || err?.status;
  const data = response?.data;
  if (data && typeof data === "object") {
    const msg = data.error?.message || data.message;
    if (typeof msg === "string" && msg) return { message: msg, code: data.error?.code, status };
  }
  if (typeof err.message === "string" && err.message && !/^fetch/i.test(err.message)) {
    return { message: err.message, status };
  }
  return { message: "Could not reach the server. Check your connection and try again.", status };
}

/**
 * Stream a chat turn via POST + SSE.
 *
 * @param {Object} params
 * @param {string} params.question
 * @param {string|null} [params.conversationId] - Continue an existing conversation
 * @param {(event: {event: string, data: any}) => void} params.onEvent
 * @param {() => void} [params.onSessionExpired] - Called on 401/403
 * @param {AbortSignal} [params.signal] - Caller-owned signal (for Stop)
 * @returns {Promise<{ok: boolean, done?: any, error?: {message: string, code?: string}, aborted?: boolean}>}
 */
export async function streamChat({
  question,
  conversationId,
  onEvent,
  onSessionExpired,
  signal,
}) {

  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const body = { question };
  if (conversationId) body.conversationId = conversationId;

  let response;
  try {
    response = await fetch(`${API_URL}/chat/stream`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: signal || undefined,
    });
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, aborted: true, error: { message: "Request aborted.", code: "ABORTED" } };
    }
    const norm = normalizeStreamError(err);
    return { ok: false, error: norm };
  }

  if (response.status === 401 || response.status === 403) {
    onSessionExpired?.();
    return { ok: false, error: { message: "Session expired. Please sign in again.", code: "SESSION_EXPIRED", status: response.status } };
  }

  if (!response.ok || !response.body) {
    let message = `Request failed with status ${response.status}`;
    try {
      const payload = await response.json();
      message = payload?.error?.message || payload?.message || message;
    } catch (_err) {
      // Non-JSON error body; keep the status message.
    }
    return { ok: false, error: { message, status: response.status } };
  }

  const parser = createSSEParser();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let donePayload = null;
  let streamError = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      for (const evt of parser.push(text)) {
        onEvent?.(evt);
        if (evt.event === "done") donePayload = evt.data;
        else if (evt.event === "error") streamError = evt.data;
      }
    }
    // Flush any final unterminated event.
    for (const evt of parser.finish()) {
      onEvent?.(evt);
      if (evt.event === "done") donePayload = evt.data;
      else if (evt.event === "error") streamError = evt.data;
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, aborted: true, error: { message: "Request aborted.", code: "ABORTED" } };
    }
    const norm = normalizeStreamError(err);
    return { ok: false, error: norm, donePayload };
  } finally {
    try {
      reader.releaseLock?.();
    } catch (_err) {
      // Ignore release errors.
    }
  }

  if (streamError) {
    return { ok: false, error: normalizeStreamError(streamError), donePayload };
  }
  if (!donePayload) {
    // Stream ended without a terminal event — do not falsely report success.
    return { ok: false, error: { message: "Stream ended unexpectedly.", code: "INCOMPLETE_STREAM" } };
  }
  return { ok: true, done: donePayload };
}

export default { streamChat, createSSEParser, normalizeStreamError, getToken };