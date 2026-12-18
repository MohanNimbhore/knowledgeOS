/**
 * ConversationSidebar - left history rail for the M4.5 chat view.
 *
 * Lists conversations from M4.4, supports new chat, selection, rename and
 * delete (with confirmation), plus loading/empty/error states and a collapsible
 * behavior on smaller screens (opens as a drawer over the chat area).
 */

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { getErrorMessage } from "@/lib/chat-api";

function timeLabel(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/**
 * @param {Object} props
 * @param {Array} props.conversations
 * @param {string|null} props.activeId
 * @param {boolean} props.loading
 * @param {string} props.error
 * @param {boolean} props.hasMore
 * @param {boolean} props.loadingMore
 * @param {() => void} props.onNewChat
 * @param {(conv: Object) => void} props.onSelect
 * @param {(id: string, title: string) => void} props.onRename
 * @param {(id: string) => void} props.onDelete
 * @param {() => void} props.onLoadMore
 * @param {boolean} props.open - mobile drawer open state
 * @param {() => void} props.onClose - mobile drawer close
 */
export default function ConversationSidebar({
  conversations,
  activeId,
  loading,
  error,
  hasMore,
  loadingMore,
  onNewChat,
  onSelect,
  onRename,
  onDelete,
  onLoadMore,
  open,
  onClose,
}) {
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState("");
  const [deletingId, setDeletingId] = useState(null);
  const renameInputRef = useRef(null);

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  const startRename = (conv) => {
    setRenamingId(conv.id);
    setRenameValue(conv.title || "");
  };

  const commitRename = () => {
    if (renamingId) onRename(renamingId, renameValue);
    setRenamingId(null);
    setRenameValue("");
  };

  const cancelRename = () => {
    setRenamingId(null);
    setRenameValue("");
  };

  const handleDelete = (conv) => {
    // Confirm before deleting (matches existing frontend pattern).
    // eslint-disable-next-line no-alert, no-confirm
    const ok = window.confirm(`Delete conversation "${conv.title || "this conversation"}"? This cannot be undone.`);
    if (!ok) return;
    setDeletingId(conv.id);
    onDelete(conv.id);
    // Clear deleting state shortly after; the list update drives the UI.
    setTimeout(() => setDeletingId(null), 0);
  };

  return (
    <>
      {/* Backdrop for mobile drawer */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className={cn(
          "fixed inset-0 z-30 bg-background/80 backdrop-blur-sm transition-opacity lg:hidden",
          open ? "opacity-100" : "pointer-events-none opacity-0"
        )}
      />

      <aside
        aria-label="Conversation history"
        className={cn(
          "fixed inset-y-0 left-0 z-40 w-72 max-w-[85vw] shrink-0 border-r border-border bg-card flex flex-col transition-transform duration-200 lg:static lg:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        )}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border p-3">
          <button
            type="button"
            onClick={onNewChat}
            className="flex flex-1 items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 5v14M5 12h14" strokeLinecap="round" />
            </svg>
            New chat
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close conversation list"
            className="rounded-md p-2 text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain">
          {loading && conversations.length === 0 ? (
            <div className="space-y-2 p-3" aria-busy="true" aria-label="Loading conversations">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-10 animate-pulse rounded-md bg-secondary" />
              ))}
            </div>
          ) : error && conversations.length === 0 ? (
            <div className="p-4 text-sm text-destructive" role="alert">
              {error}
              <button
                type="button"
                onClick={onLoadMore}
                className="mt-2 rounded border border-border px-2 py-1 text-xs hover:bg-secondary"
              >
                Retry
              </button>
            </div>
          ) : conversations.length === 0 ? (
            <div className="p-4 text-sm text-muted-foreground">
              No conversations yet. Start a new chat to begin.
            </div>
          ) : (
            <ul className="space-y-1 p-2" role="list">
              {conversations.map((conv) => {
                const isActive = conv.id === activeId;
                const isRenaming = renamingId === conv.id;
                const isDeleting = deletingId === conv.id;
                return (
                  <li key={conv.id}>
                    {isRenaming ? (
                      <div className="rounded-md border border-primary/50 bg-secondary p-1.5">
                        <label htmlFor={`rename-${conv.id}`} className="sr-only">
                          Conversation title
                        </label>
                        <input
                          id={`rename-${conv.id}`}
                          ref={renameInputRef}
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename();
                            else if (e.key === "Escape") cancelRename();
                          }}
                          onBlur={commitRename}
                          className="w-full rounded border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                      </div>
                    ) : (
                      <div
                        className={cn(
                          "group flex items-center gap-1 rounded-md px-2 py-2 transition-colors",
                          isActive
                            ? "bg-secondary text-foreground"
                            : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => onSelect(conv)}
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                        >
                          <span className="block truncate text-sm">{conv.title || "Untitled conversation"}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {timeLabel(conv.updatedAt)}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            type="button"
                            aria-label={`Rename ${conv.title || "conversation"}`}
                            onClick={() => startRename(conv)}
                            className="rounded p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                              <path d="M12 20h9" strokeLinecap="round" />
                              <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${conv.title || "conversation"}`}
                            disabled={isDeleting}
                            onClick={() => handleDelete(conv)}
                            className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                              <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {hasMore && (
          <div className="border-t border-border p-2">
            <button
              type="button"
              onClick={onLoadMore}
              disabled={loadingMore}
              className="w-full rounded-md border border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-secondary disabled:opacity-50"
            >
              {loadingMore ? "Loading..." : "Load more"}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}