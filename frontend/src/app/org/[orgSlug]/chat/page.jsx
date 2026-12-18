"use client";

/**
 * Chat page - KnowledgeOS AI assistant (M4.5 Chat UI Integration).
 *
 * Route: /org/[orgSlug]/chat
 *
 * Composes the conversation sidebar and the main chat thread. Persists via the
 * existing M4.4 conversation APIs and streams replies through the M4.3 SSE
 * endpoint (fetch + ReadableStream). Reuses the in-memory auth token; it does
 * not store tokens in localStorage. On session expiry it clears the token and
 * redirects to login.
 */

import { useEffect, useState, useCallback } from "react";
import { useRouter, usePathname } from "next/navigation";
import { removeToken } from "@/lib/auth";
import { getErrorMessage, isAuthError } from "@/lib/chat-api";
import { useChatThread } from "@/hooks/use-chat-thread";
import ConversationSidebar from "@/components/chat/conversation-sidebar";
import ChatThread from "@/components/chat/chat-thread";
import { Button } from "@/components/ui/button";

export default function ChatPage() {
  const router = useRouter();
  const pathname = usePathname();

  // Org slug from /org/[orgSlug]/chat
  const orgSlug = pathname ? pathname.split("/")[2] : "";

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [input, setInput] = useState("");
  const [startingError, setStartingError] = useState("");

  const handleSessionExpired = useCallback(() => {
    removeToken();
    router.push("/login");
  }, [router]);

  const {
    conversations,
    conversationsLoading,
    conversationsError,
    hasMoreConversations,
    loadingMoreConversations,
    activeConversationId,
    activeTitle,
    messages,
    loadingMessages,
    messagesError,
    isStreaming,
    streamError,
    sessionExpired,
    sendMessage,
    stop,
    retry,
    newChat,
    selectConversation,
    renameConversation,
    removeConversation,
    refreshConversations,
    loadMoreConversations,
  } = useChatThread({ orgSlug, onSessionExpired: handleSessionExpired });

  // Conversation list is loaded by the hook on mount. Session expiry
  // redirects via onSessionExpired / the sessionExpired effect below.

  // If the session expired, the hook set state and called onSessionExpired
  // (redirect). Guard against rendering a broken composer meanwhile.
  useEffect(() => {
    if (sessionExpired) {
      removeToken();
      router.push("/login");
    }
  }, [sessionExpired, router]);

  const handleSend = useCallback(
    async (text) => {
      const value = text ?? input;
      if (!value || !value.trim()) return;
      setStartingError("");
      await sendMessage(value);
      // Clear composer on dispatch; the hook reconciles server truth on success.
      setInput("");
    },
    [input, sendMessage]
  );

  const handleNewChat = useCallback(() => {
    newChat();
    setSidebarOpen(false);
  }, [newChat]);

  const handleSelect = useCallback(
    (conv) => {
      selectConversation(conv);
      setSidebarOpen(false);
    },
    [selectConversation]
  );

  const handleDelete = useCallback(
    async (id) => {
      const ok = await removeConversation(id);
      if (!ok) setStartingError("Failed to delete conversation.");
    },
    [removeConversation]
  );

  const handleRename = useCallback(
    async (id, title) => {
      const ok = await renameConversation(id, title);
      if (!ok) setStartingError("Failed to rename conversation.");
      return ok;
    },
    [renameConversation]
  );

  const disabled = sessionExpired;

  const showInitialLoading = conversationsLoading && messages.length === 0 && !activeConversationId;

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-background text-foreground">
      {/* Mobile menu trigger */}
      <button
        type="button"
        onClick={() => setSidebarOpen(true)}
        aria-label="Open conversation list"
        className="fixed left-3 top-3 z-30 rounded-md border border-border bg-card p-2 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
      >
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
        </svg>
      </button>

      <ConversationSidebar
        conversations={conversations}
        activeId={activeConversationId}
        loading={conversationsLoading}
        error={conversationsError}
        hasMore={hasMoreConversations}
        loadingMore={loadingMoreConversations}
        onNewChat={handleNewChat}
        onSelect={handleSelect}
        onRename={handleRename}
        onDelete={handleDelete}
        onLoadMore={() => loadMoreConversations()}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <main className="flex min-w-0 flex-1 flex-col lg:pl-0">
        {/* Top bar (mobile title + desktop breadcrumb-ish) */}
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-3 sm:px-4">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-foreground">
              {activeTitle || (isStreaming ? "Assistant" : "New chat")}
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              {orgSlug ? `Organization: ${orgSlug}` : "AI Assistant"}
            </p>
          </div>
        </header>

        {startingError && (
          <div role="alert" className="mx-auto mt-2 w-full max-w-3xl px-3 sm:px-4">
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {startingError}
            </div>
          </div>
        )}

        {showInitialLoading ? (
          <div className="flex flex-1 items-center justify-center" aria-busy="true">
            <div className="flex flex-col items-center gap-3">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <p className="text-sm text-muted-foreground">Loading conversations...</p>
            </div>
          </div>
        ) : messagesError && messages.length === 0 && !activeConversationId ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="max-w-sm text-center">
              <p className="text-sm text-destructive">{messagesError}</p>
              <Button
                variant="outline"
                className="mt-4"
                onClick={() => refreshConversations()}
              >
                Try again
              </Button>
            </div>
          </div>
        ) : (
          <ChatThread
            messages={messages}
            isStreaming={isStreaming}
            streamError={streamError || messagesError}
            onRetry={retry}
            onSend={handleSend}
            onStop={stop}
            input={input}
            onInputChange={setInput}
            disabled={disabled}
          />
        )}
      </main>
    </div>
  );
}