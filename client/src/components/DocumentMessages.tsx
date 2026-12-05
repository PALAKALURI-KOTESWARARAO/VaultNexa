import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type DocumentMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { UserAvatar } from './UserAvatar';

interface DocumentMessagesProps {
  documentId: string;
}

export function DocumentMessages({ documentId }: DocumentMessagesProps) {
  const { user } = useAuth();
  const [messages, setMessages] = useState<DocumentMessage[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const initialScrolledRef = useRef(false);

  const loadLatest = useCallback(async () => {
    try {
      const res = await api.listMessages(documentId, { limit: 100 });
      setMessages((prev) => {
        // Preserve any older messages already loaded above the latest 100 window
        if (prev.length > res.messages.length && res.messages.length > 0) {
          const earliestLatestSeq = BigInt(res.messages[0].seq);
          const older = prev.filter((m) => BigInt(m.seq) < earliestLatestSeq);
          return [...older, ...res.messages];
        }
        return res.messages;
      });
      setTotalCount(res.totalCount);
      setHasMore((prevHasMore) => prevHasMore || res.hasMore);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load messages');
    } finally {
      setLoading(false);
    }
  }, [documentId]);

  useEffect(() => {
    initialScrolledRef.current = false;
    setLoading(true);
    void loadLatest();

    // Poll every 4s so collaborators see incoming messages automatically
    const interval = setInterval(() => {
      void loadLatest();
    }, 4000);
    return () => clearInterval(interval);
  }, [loadLatest]);

  useEffect(() => {
    if (!initialScrolledRef.current && messages.length > 0) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
      initialScrolledRef.current = true;
    }
  }, [messages.length]);

  async function handleLoadOlder() {
    if (messages.length === 0 || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await api.listMessages(documentId, {
        limit: 100,
        beforeSeq: messages[0].seq,
      });
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const older = res.messages.filter((m) => !seen.has(m.id));
        return [...older, ...prev];
      });
      setHasMore(res.hasMore);
      setTotalCount(res.totalCount);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load older messages');
    } finally {
      setLoadingOlder(false);
    }
  }

  async function submitMessage() {
    const trimmed = body.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await api.sendMessage(documentId, trimmed);
      setBody('');
      setMessages((prev) => [...prev, res.message]);
      setTotalCount((c) => c + 1);
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 30);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submitMessage();
  }

  return (
    <div className="messages-panel">
      <div className="messages-header">
        <div>
          <h2>Document Messages ({totalCount})</h2>
          <p className="muted small">
            Live thread restricted to the owner and actively shared collaborators.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={() => void loadLatest()}
        >
          Refresh
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      <div className="messages-thread" aria-live="polite">
        {hasMore && (
          <div className="load-older-wrap">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={loadingOlder}
              onClick={() => void handleLoadOlder()}
            >
              {loadingOlder ? 'Loading…' : 'Load older messages'}
            </button>
          </div>
        )}

        {loading ? (
          <p className="muted small">Loading messages…</p>
        ) : messages.length === 0 ? (
          <div className="messages-empty">
            No messages yet. Start a secure conversation about this document below.
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = user?.id === msg.senderId;
            return (
              <div
                key={msg.id}
                className={`message-bubble ${isMine ? 'is-mine' : 'is-theirs'}`}
              >
                <div className="message-meta">
                  <UserAvatar userId={msg.senderId} name={msg.senderName} size="sm" />
                  <span className="message-sender">
                    {isMine ? 'You' : msg.senderName}
                  </span>
                  {msg.isOwner && <span className="badge badge-owner">Owner</span>}
                  <span className="message-time">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div className="message-body">{msg.body}</div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSubmit} className="message-composer">
        <textarea
          rows={2}
          maxLength={2000}
          placeholder="Write a message… (Enter to send, Shift+Enter for new line)"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submitMessage();
            }
          }}
        />
        <div className="message-composer-footer">
          <span className="muted small">{body.length}/2000</span>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={sending || !body.trim()}
          >
            {sending ? 'Sending…' : 'Send Message'}
          </button>
        </div>
      </form>
    </div>
  );
}
