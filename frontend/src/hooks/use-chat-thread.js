/**
 * useChatThread - state orchestration for the M4.5 chat UI.
 *
 * Responsibilities:
 * - Conversation list (cursor-paginated) + CRUD (create/select/rename/delete).
 * - Load a conversation's messages (paged, oldest-first per the API contract).
 * - Send a user message: ensure a conversation exists (create on first turn),
 *   stream the reply via POST/SSE, and render tokens/sources progressively.
 * - On a successful persisted turn, reconcile by replacing the thread with the
 *   server's authoritative messages (deduped by id, optimistic temp ids dropped)
 *   and refresh the sidebar. This avoids duplicates and never trusts the local
 *   optimistic state as final.
 * - Stop aborts the in-flight request (no false "complete"); errors mark the
 *   assistant message and support retry of the last user turn.
 * - Session expiry (401/403) surfaces a dedicated state and onSessionExpired.
 *
 * The backend creates the conversation atomically with the first persisted turn
 * when none is active; here we pre-create with a deterministic title on the
 * first message so the conversation id is stable during streaming and appears
 * in history immediately. If creation fails we fall back to letting the backend
 * create it (omitting conversationId).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  listConversations,
  createConversation,
  getMessages,
  updateConversationTitle,
  deleteConversation,
  getErrorMessage,
  isAuthError,
} from "../lib/chat-api";
import { streamChat } from "../lib/stream-client";

const MESSAGE_PAGE_SIZE = 200;
const MAX_PAGES = 50;

let tmpCounter = 0;
function tmpId(prefix) {
  tmpCounter += 1;
  return `tmp-${prefix}-${Date.now()}-${tmpCounter}`;
}

/**
 * Deterministic title mirror of the backend deriveTitle (collapse whitespace,
 * truncate to 80 chars + "...").
 */
function deriveTitle(question) {
  const cleaned = String(question).replace(/\s+/g, " ").trim();
  if (!cleaned) return "New conversation";
  if (cleaned.length <= 80) return cleaned;
  return `${cleaned.slice(0, 80).replace(/\s+\S*$/, "")}...`;
}

/**
 * Fetch all messages for a conversation by paging forward until exhausted
 * (or a safety cap). Returns an ascending, deduped list.
 */
async function fetchAllMessages(conversationId) {
  const accumulated = [];
  const seen = new Set();
  let cursor = null;
  let pages = 0;
  let hasMore = true;

  while (hasMore && pages < MAX_PAGES) {
    const page = await getMessages(conversationId, { limit: MESSAGE_PAGE_SIZE, cursor });
    for (const m of page.messages) {
      if (!m || !m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      accumulated.push(m);
    }
    hasMore = page.hasMore;
    cursor = page.nextCursor;
    pages += 1;
    if (!hasMore || !cursor) break;
  }

  accumulated.sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    if (ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id));
  });
  return accumulated;
}

import { mergeConversations } from "../lib/merge-conversations";

export function useChatThread({ orgSlug, onSessionExpired } = {}) {
  const [conversations, setConversations] = useState([]);
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [conversationsError, setConversationsError] = useState("");
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false);
  const nextCursorRef = useRef(null);

  const [activeConversationId, setActiveConversationId] = useState(null);
  const [activeTitle, setActiveTitle] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [messagesError, setMessagesError] = useState("");

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);

  const abortRef = useRef(null);
  const requestIdRef = useRef(0);
  const isStreamingRef = useRef(false);
  const lastAttemptRef = useRef(null); // { question, conversationId } for retry

  const handleAuthError = useCallback(
    (err) => {
      if (isAuthError(err)) {
        setSessionExpired(true);
        try { onSessionExpired?.(); } catch (_err) { /* ignore */ }
        return true;
      }
      return false;
    },
    [onSessionExpired]
  );

  const loadConversations = useCallback(
    async ({ reset = false, cursor = null, silent = false } = {}) => {
      if (!silent) setConversationsLoading(true);
      if (!silent) setConversationsError("");
      try {
        const res = await listConversations({
          limit: 20,
          cursor: reset ? null : cursor || nextCursorRef.current,
        });
        setConversations((prev) => (reset ? res.conversations : mergeConversations(prev, res.conversations)));
        setHasMoreConversations(res.hasMore);
        nextCursorRef.current = res.nextCursor;
      } catch (err) {
        if (handleAuthError(err)) return;
        if (!silent) setConversationsError(getErrorMessage(err, "Failed to load conversations."));
      } finally {
        if (!silent) setConversationsLoading(false);
      }
    },
    [handleAuthError]
  );

  const loadMoreConversations = useCallback(async () => {
    if (loadingMoreConversations || !hasMoreConversations) return;
    setLoadingMoreConversations(true);
    try {
      await loadConversations({ reset: false, silent: true });
    } finally {
      setLoadingMoreConversations(false);
    }
  }, [loadingMoreConversations, hasMoreConversations, loadConversations]);

  const loadMessages = useCallback(
    async (conversationId) => {
      setLoadingMessages(true);
      setMessagesError("");
      try {
        const full = await fetchAllMessages(conversationId);
        setMessages(full);
      } catch (err) {
        if (err?.name === "AbortError") return;
        if (handleAuthError(err)) return;
        setMessagesError(getErrorMessage(err, "Failed to load messages."));
        setMessages([]);
      } finally {
        setLoadingMessages(false);
      }
    },
    [handleAuthError]
  );

  const selectConversation = useCallback(
    async (conversation) => {
      if (!conversation) return;
      // Abort any in-flight stream to avoid cross-talk when switching.
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      isStreamingRef.current = false;
      setIsStreaming(false);
      setStreamError("");
      setActiveConversationId(conversation.id);
      setActiveTitle(conversation.title || null);
      setMessages([]);
      await loadMessages(conversation.id);
    },
    [loadMessages]
  );

  const newChat = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    isStreamingRef.current = false;
    setIsStreaming(false);
    setStreamError("");
    setMessages([]);
    setActiveConversationId(null);
    setActiveTitle(null);
    setMessagesError("");
  }, []);

  const ensureConversationFor = useCallback(
    async (question) => {
      // If we already have an active conversation, reuse it.
      if (activeConversationId) return activeConversationId;
      // Otherwise pre-create with a deterministic title so the id is stable
      // during streaming and the conversation appears in history immediately.
      try {
        const created = await createConversation(deriveTitle(question));
        if (created?.id) {
          setActiveConversationId(created.id);
          setActiveTitle(created.title || deriveTitle(question));
          setConversations((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
          return created.id;
        }
        return null;
      } catch (err) {
        if (handleAuthError(err)) return null;
        // Fall back to letting the backend create it on the first turn.
        return null;
      }
    },
    [activeConversationId, handleAuthError]
  );

  const sendMessage = useCallback(
    async (rawText) => {
      const question = String(rawText || "").trim();
      if (!question || isStreamingRef.current) return;

      const requestId = ++requestIdRef.current;
      isStreamingRef.current = true;
      setIsStreaming(true);
      setStreamError("");
      setMessagesError("");

      // Ensure a conversation exists (create on first turn).
      let convId = await ensureConversationFor(question);
      if (requestIdRef.current !== requestId) return; // superseded while awaiting create

      const now = new Date().toISOString();
      const userMsg = {
        id: tmpId("u"),
        role: "user",
        content: question,
        createdAt: now,
        status: "ready",
      };
      const assistantMsg = {
        id: tmpId("a"),
        role: "assistant",
        content: "",
        sources: [],
        createdAt: new Date().toISOString(),
        status: "streaming",
      };

      lastAttemptRef.current = { question, conversationId: convId, userId: userMsg.id, assistantId: assistantMsg.id };

      setMessages((prev) => [...prev, userMsg, assistantMsg]);

      const controller = new AbortController();
      abortRef.current = controller;

      let donePayload = null;

      try {
        const result = await streamChat({
          question,
          conversationId: convId,
          signal: controller.signal,
          onEvent: (evt) => {
            if (requestIdRef.current !== requestId) return;
            if (evt.event === "token") {
              const text = evt.data?.text || "";
              if (!text) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsg.id ? { ...m, content: m.content + text } : m
                )
              );
            } else if (evt.event === "sources") {
              const sources = Array.isArray(evt.data?.sources) ? evt.data.sources : [];
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantMsg.id ? { ...m, sources } : m))
              );
            } else if (evt.event === "done") {
              donePayload = evt.data || {};
            }
          },
          onSessionExpired: () => {
            setSessionExpired(true);
            try { onSessionExpired?.(); } catch (_err) { /* ignore */ }
          },
        });

        if (requestIdRef.current !== requestId) return;

        if (result.aborted) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsg.id ? { ...m, status: "interrupted" } : m
            )
          );
          setIsStreaming(false);
          isStreamingRef.current = false;
          abortRef.current = null;
          return;
        }

        if (!result.ok) {
          const msg = (result.error && result.error.message) || "Failed to send message.";
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsg.id
                ? { ...m, status: "error", errorMessage: msg }
                : m
            )
          );
          setStreamError(msg);
          setIsStreaming(false);
          isStreamingRef.current = false;
          abortRef.current = null;
          return;
        }

        const done = donePayload || {};
        const finalConvId = done.conversationId || convId;

        if (done.conversationId && done.conversationId !== activeConversationId) {
          setActiveConversationId(done.conversationId);
        }

        if (done.persisted) {
          // Reconcile with server truth (authoritative, deduped, temps dropped).
          if (finalConvId) {
            try {
              const full = await fetchAllMessages(finalConvId);
              if (requestIdRef.current === requestId) {
                setMessages(full);
              }
            } catch (err) {
              if (handleAuthError(err)) return;
              // Non-fatal: keep optimistic messages (they are reconciled on next success).
              if (requestIdRef.current === requestId) {
                setMessages((prev) => [...prev]);
              }
            }
          }
          // Refresh sidebar so the new/updated conversation is ordered first.
          try {
            await loadConversations({ reset: true, silent: true });
          } catch (_err) { /* silent */ }
          if (requestIdRef.current === requestId) setIsStreaming(false);
          isStreamingRef.current = false;
          abortRef.current = null;
          lastAttemptRef.current = { question, conversationId: finalConvId || convId };
          return;
        }

        // Not persisted: keep optimistic content, flag for retry.
        if (requestIdRef.current === requestId) {
          const note =
            (done && done.persistenceError) || "Your message was not saved. Please retry.";
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsg.id
                ? { ...m, status: "error", errorMessage: note }
                : m
            )
          );
          setStreamError(note);
          lastAttemptRef.current = { question, conversationId: convId, userId: userMsg.id, assistantId: assistantMsg.id };
        }
        setIsStreaming(false);
        isStreamingRef.current = false;
        abortRef.current = null;
      } catch (err) {
        if (requestIdRef.current !== requestId) return;
        const msg = getErrorMessage(err, "Network error. Please try again.");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsg.id ? { ...m, status: "error", errorMessage: msg } : m
          )
        );
        setStreamError(msg);
        setIsStreaming(false);
        isStreamingRef.current = false;
        abortRef.current = null;
      }
    },
    [
      activeConversationId,
      activeTitle,
      ensureConversationFor,
      handleAuthError,
      loadConversations,
    ]
  );

  const stop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    isStreamingRef.current = false;
    setIsStreaming(false);
  }, []);

  const retry = useCallback(async () => {
    const attempt = lastAttemptRef.current;
    if (!attempt || isStreamingRef.current) return;
    // Remove the exact messages of the failed attempt, then resend the question.
    setMessages((prev) =>
      prev.filter((m) => m.id !== attempt.userId && m.id !== attempt.assistantId)
    );
    await sendMessage(attempt.question);
  }, [sendMessage]);

  const renameConversation = useCallback(
    async (conversationId, title) => {
      const trimmed = String(title || "").trim();
      if (!trimmed) return false;
      try {
        const updated = await updateConversationTitle(conversationId, trimmed);
        setConversations((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, ...(updated || {}) } : c))
        );
        if (activeConversationId === conversationId) setActiveTitle(updated?.title || trimmed);
        return true;
      } catch (err) {
        if (handleAuthError(err)) return false;
        return false;
      }
    },
    [activeConversationId, handleAuthError]
  );

  const removeConversation = useCallback(
    async (conversationId) => {
      try {
        await deleteConversation(conversationId);
      } catch (err) {
        if (handleAuthError(err)) return false;
        return false;
      }
      setConversations((prev) => prev.filter((c) => c.id !== conversationId));
      if (activeConversationId === conversationId) {
        setActiveConversationId(null);
        setActiveTitle(null);
        setMessages([]);
      }
      return true;
    },
    [activeConversationId, handleAuthError]
  );

// Initial load (runs once on mount).
  const initialLoadRef = useRef(false);
  useEffect(() => {
    if (initialLoadRef.current) return;
    initialLoadRef.current = true;
    loadConversations({ reset: true });
  }, [loadConversations]);

  const refreshConversations = useCallback(() => loadConversations({ reset: true }), [loadConversations]);

  return {
    orgSlug,
    conversations,
    conversationsLoading,
    conversationsError,
    hasMoreConversations,
    loadingMoreConversations,
    loadMoreConversations,
    activeConversationId,
    activeTitle,
    messages,
    loadingMessages,
    messagesError,
    isStreaming,
    streamError,
    sessionExpired,
    setSessionExpired,
    sendMessage,
    stop,
    retry,
    newChat,
    selectConversation,
    renameConversation,
    removeConversation,
    refreshConversations,
    hasLoadedInitial: !conversationsLoading,
  };
}

export default useChatThread;