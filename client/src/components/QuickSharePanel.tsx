import { useEffect, useState, type FormEvent } from 'react';
import {
  api,
  ApiError,
  type Colleague,
  type DocumentShare,
  type SharePermission,
} from '../api/client';

interface QuickSharePanelProps {
  documentId: string;
  shares: DocumentShare[];
  onUpdated: () => Promise<void> | void;
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
}

export function QuickSharePanel({
  documentId,
  shares,
  onUpdated,
  onStatus,
  onError,
}: QuickSharePanelProps) {
  const [query, setQuery] = useState('');
  const [selectedEmails, setSelectedEmails] = useState<string[]>([]);
  const [permission, setPermission] = useState<SharePermission>('view');
  const [colleagues, setColleagues] = useState<Colleague[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const res = await api.searchColleagues(query);
        if (active) {
          setColleagues(res.colleagues);
        }
      } catch {
        // Ignore directory lookup failures silently
      }
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);

  const activeShareEmails = new Set(shares.map((s) => s.sharedWithEmail.toLowerCase()));
  const suggestions = colleagues.filter(
    (c) =>
      !activeShareEmails.has(c.email.toLowerCase()) &&
      !selectedEmails.includes(c.email.toLowerCase())
  );

  function addRecipient(email: string) {
    const clean = email.trim().toLowerCase();
    if (!clean || selectedEmails.includes(clean)) return;
    setSelectedEmails((prev) => [...prev, clean]);
    setQuery('');
  }

  function removeRecipient(email: string) {
    setSelectedEmails((prev) => prev.filter((e) => e !== email));
  }

  async function handleGrant(e: FormEvent) {
    e.preventDefault();
    const targets = [...selectedEmails];
    if (query.trim().includes('@')) {
      const typed = query.trim().toLowerCase();
      if (!targets.includes(typed)) targets.push(typed);
    }
    if (targets.length === 0) {
      onError?.('Enter or select at least one colleague email.');
      return;
    }

    setSubmitting(true);
    try {
      for (const email of targets) {
        await api.shareDocument(documentId, { email, permission });
      }
      setSelectedEmails([]);
      setQuery('');
      onStatus?.(
        `Granted ${permission} access to ${targets.length} recipient${targets.length > 1 ? 's' : ''}.`
      );
      await onUpdated();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed to share document');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTogglePermission(share: DocumentShare) {
    const nextPerm: SharePermission = share.permission === 'view' ? 'download' : 'view';
    try {
      await api.shareDocument(documentId, {
        email: share.sharedWithEmail,
        permission: nextPerm,
      });
      onStatus?.(`Updated ${share.sharedWithEmail} to ${nextPerm}.`);
      await onUpdated();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed to update permission');
    }
  }

  async function handleRevoke(share: DocumentShare) {
    try {
      await api.revokeShare(documentId, share.sharedWithUserId);
      onStatus?.(`Revoked access for ${share.sharedWithEmail}. Effective immediately.`);
      await onUpdated();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed to revoke access');
    }
  }

  function copyShareLink(shareToken: string) {
    const link = `${window.location.origin}/shared/${shareToken}`;
    void navigator.clipboard.writeText(link);
    onStatus?.(`Copied secure share link. Only works for the granted user while unrevoked.`);
  }

  return (
    <div className="stack-md">
      <form onSubmit={handleGrant} className="quick-share-form">
        <div className="recipient-box">
          {selectedEmails.length > 0 && (
            <div className="recipient-chips">
              {selectedEmails.map((email) => (
                <span key={email} className="recipient-chip">
                  {email}
                  <button
                    type="button"
                    className="chip-remove"
                    onClick={() => removeRecipient(email)}
                    aria-label={`Remove ${email}`}
                  >
                    &times;
                  </button>
                </span>
              ))}
            </div>
          )}

          <input
            type="text"
            placeholder="Search colleague name/email or type email…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && query.includes('@') && selectedEmails.length === 0) {
                // Allow direct form submit on Enter
                return;
              }
              if ((e.key === ',' || e.key === 'Tab') && query.includes('@')) {
                e.preventDefault();
                addRecipient(query.replace(',', ''));
              }
            }}
          />
        </div>

        {suggestions.length > 0 && (
          <div className="colleague-suggestions" role="listbox" aria-label="Colleague suggestions">
            {suggestions.slice(0, 5).map((c) => (
              <button
                key={c.id}
                type="button"
                className="suggestion-chip"
                onClick={() => addRecipient(c.email)}
              >
                <span className="suggestion-name">{c.name}</span>
                <span className="suggestion-email">{c.email}</span>
                <span className="suggestion-add">+ Add</span>
              </button>
            ))}
          </div>
        )}

        <div className="share-controls-row">
          <div className="perm-toggle" role="group" aria-label="Permission level">
            <button
              type="button"
              className={`perm-opt ${permission === 'view' ? 'is-active' : ''}`}
              onClick={() => setPermission('view')}
            >
              View Only
            </button>
            <button
              type="button"
              className={`perm-opt ${permission === 'download' ? 'is-active' : ''}`}
              onClick={() => setPermission('download')}
            >
              View &amp; Download
            </button>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Sharing…' : 'Share Now'}
          </button>
        </div>
      </form>

      {shares.length === 0 ? (
        <p className="empty-state">
          Private document — select a colleague above for instant sharing.
        </p>
      ) : (
        <div className="shares-list">
          {shares.map((s) => (
            <div key={s.id} className="share-row">
              <div className="share-row-user">
                <strong>{s.sharedWithName}</strong>
                <span className="muted small">{s.sharedWithEmail}</span>
              </div>
              <div className="share-row-actions">
                <button
                  type="button"
                  className={`badge badge-btn ${
                    s.permission === 'download' ? 'badge-download' : 'badge-view'
                  }`}
                  title="Click to switch between View Only and Download"
                  onClick={() => void handleTogglePermission(s)}
                >
                  {s.permission === 'download' ? 'Download ⇄' : 'View Only ⇄'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => copyShareLink(s.shareToken)}
                >
                  Copy Link
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => void handleRevoke(s)}
                >
                  Revoke
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
