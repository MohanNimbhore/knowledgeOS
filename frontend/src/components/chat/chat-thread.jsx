/**
 * ChatThread - main chat area for M4.5.
 *
 * Renders the welcome/empty state, a scrollable message list (user vs assistant
 * bubbles), and the composer. Handles Enter to send / Shift+Enter newline,
 * disabling send on empty whitespace, streaming indicators, stop, error/retry,
 * auto-scroll (only when pinned near bottom), and reduced motion via
 * framer-motion's useReducedMotion. Sources are preserved from the backend and
 * shown minimally (no fabricated citation metadata) for M5 to build on.
 */

import { useEffect, useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

function ScrollToBottomButton({ onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Scroll to newest message"
      className="absolute bottom-24 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-card p-2 text-muted-foreground shadow-lg hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M12 5v14M6 13l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function MessageBubble({ message, reducedMotion }) {
  const isUser = message.role === "user";
  const isStreaming = message.status === "streaming";
  const isError = message.status === "error" || message.status === "interrupted";

  const bubble = cn(
    "max-w-[85%] whitespace-pre-wrap break-words px-4 py-2.5 text-sm sm:text-base",
    isUser
      ? "bg-primary text-primary-foreground rounded-2xl rounded-br-sm"
      : "bg-card border border-border text-foreground rounded-2xl rounded-bl-sm",
    isStreaming && "opacity-90",
    isError && "border-destructive/50 bg-destructive/5"
  );

  const content = (
    <>
      {message.content ? (
        <span className="whitespace-pre-wrap">{message.content}</span>
      ) : (
        isStreaming && <StreamingDots />
      )}
      {isStreaming && (
        <span className="ml-1 inline-flex items-center gap-1 align-middle" aria-hidden="true">
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-current" style={{ animationDelay: "0ms" }} />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-current" style={{ animationDelay: "150ms" }} />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-current" style={{ animationDelay: "300ms" }} />
        </span>
      )}
    </>
  );

  return (
    <div
      role="log"
      aria-live="polite"
      className={cn("flex w-full items-end gap-2", isUser ? "justify-end" : "justify-start")}
    >
      {!isUser && (
        <div
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" strokeLinejoin="round" />
          </svg>
        </div>
      )}
      <div className="flex max-w-[85%] flex-col gap-1">
        <motion.div
          initial={reducedMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.18 }}
          className={bubble}
        >
          {content}
        </motion.div>

        {message.sources && message.sources.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {message.sources.map((source, idx) => (
              <span
                key={source?.citationId || source?.chunkId || idx}
                className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 text-xs text-muted-foreground"
                title={source?.documentTitle || source?.chunkId || "Source"}
              >
                <span className="font-mono">{source?.citationId || `[S${idx + 1}]`}</span>
                {source?.documentTitle ? (
                  <span className="max-w-[12rem] truncate">{source.documentTitle}</span>
                ) : null}
              </span>
            ))}
          </div>
        )}

        {(isError || isStreaming) && (
          <div className="flex items-center gap-2 text-xs">
            {isError && (
              <span className="text-destructive">
                {message.status === "interrupted"
                  ? "Response stopped."
                  : message.errorMessage || "Something went wrong."}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function StreamingDots() {
  return (
    <span className="inline-flex items-center gap-1" role="status" aria-label="Assistant is responding">
      <span className="h-2 w-2 animate-pulse rounded-full bg-current" />
      <span className="h-2 w-2 animate-pulse rounded-full bg-current" style={{ animationDelay: "150ms" }} />
      <span className="h-2 w-2 animate-pulse rounded-full bg-current" style={{ animationDelay: "300ms" }} />
    </span>
  );
}

function WelcomeState({ onSuggestion }) {
  const suggestions = [
    "What does our policy say about expenses?",
    "Summarize the key themes in recent documents",
    "How do I request access to a file?",
  ];
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 p-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <svg className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" strokeLinejoin="round" />
        </svg>
      </div>
      <div>
        <h2 className="text-xl font-semibold text-foreground sm:text-2xl">How can I help?</h2>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          Ask a question about your organization&apos;s documents. Answers are grounded in your
          knowledge base.
        </p>
      </div>
      <div className="flex w-full max-w-md flex-col gap-2">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onSuggestion(s)}
            className="rounded-lg border border-border bg-card px-4 py-2.5 text-left text-sm text-foreground transition-colors hover:border-primary/50 hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  onStop,
  disabled,
  isStreaming,
  expiresSession,
}) {
  const textareaRef = useRef(null);

  // Auto-grow the textarea up to a max height.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  const canSend = value.trim().length > 0 && !isStreaming && !disabled;

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (canSend) onSend();
    }
  };

  return (
    <div className="border-t border-border bg-card p-3 sm:p-4">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-end gap-2 rounded-xl border border-border bg-background p-2 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-ring/40">
          <label htmlFor="chat-input" className="sr-only">
            Message your assistant
          </label>
          <textarea
            id="chat-input"
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            placeholder={isStreaming ? "Assistant is responding..." : "Ask a question..."}
            className="max-h-[200px] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none disabled:opacity-60"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop generating"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-secondary px-3 text-sm font-medium text-secondary-foreground hover:bg-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="h-2.5 w-2.5 rounded-sm bg-current" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={onSend}
              disabled={!canSend}
              aria-label="Send message"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Send
            </button>
          )}
        </div>
        <p className="mt-1.5 px-1 text-xs text-muted-foreground">
          Shift + Enter for a new line. Answers may be inaccurate; verify important information.
        </p>
      </div>
    </div>
  );
}

/**
 * @param {Object} props
 * @param {Object[]} props.messages
 * @param {boolean} props.isStreaming
 * @param {string} props.streamError
 * @param {() => void} props.onRetry
 * @param {(text: string) => void} props.onSend
 * @param {(text: string) => void} props.onStop
 * @param {string} props.input
 * @param {(v: string) => void} props.onInputChange
 * @param {boolean} props.disabled
 */
export default function ChatThread({
  messages,
  isStreaming,
  streamError,
  onRetry,
  onSend,
  onStop,
  input,
  onInputChange,
  disabled,
}) {
  const scrollRef = useRef(null);
  const bottomRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const reducedMotion = useReducedMotion();

  // Auto-scroll only when the user is already near the bottom.
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" });
  }, [messages, isStreaming, reducedMotion]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    stickToBottomRef.current = nearBottom;
  };

  const scrollToBottom = () => {
    stickToBottomRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" });
  };

  const showScrollButton =
    !isStreaming &&
    messages.length > 0 &&
    scrollRef.current &&
    scrollRef.current.scrollHeight - scrollRef.current.scrollTop - scrollRef.current.clientHeight > 120;

  const hasMessages = messages.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto" onScroll={handleScroll}>
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-3 py-6 sm:px-4">
          {!hasMessages && !isStreaming && (
            <WelcomeState onSuggestion={onSend} />
          )}

          {hasMessages &&
            messages.map((m) => <MessageBubble key={m.id} message={m} reducedMotion={!!reducedMotion} />)}

          <div ref={bottomRef} aria-hidden="true" className="h-px" />
        </div>
      </div>

      {showScrollButton && <ScrollToBottomButton onClick={scrollToBottom} />}

      {streamError && (
        <div
          role="alert"
          className="mx-auto w-full max-w-3xl px-3 sm:px-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <span>{streamError}</span>
            <button
              type="button"
              onClick={onRetry}
              disabled={isStreaming}
              className="rounded-md border border-destructive/40 px-2 py-1 text-xs font-medium hover:bg-destructive/10 disabled:opacity-50"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      <Composer
        value={input}
        onChange={onInputChange}
        onSend={onSend}
        onStop={onStop}
        disabled={disabled}
        isStreaming={isStreaming}
      />
    </div>
  );
}