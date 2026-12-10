import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type DocumentItem, type DocumentShare } from '../api/client';
import { QuickSharePanel } from './QuickSharePanel';

interface QuickShareModalProps {
  document: DocumentItem;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}

export function QuickShareModal({ document, onClose, onChanged }: QuickShareModalProps) {
  const [shares, setShares] = useState<DocumentShare[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const loadShares = useCallback(async () => {
    try {
      const res = await api.getDocument(document.id);
      setShares(res.shares ?? []);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load shares');
    } finally {
      setLoading(false);
    }
  }, [document.id, onChanged]);

  useEffect(() => {
    void loadShares();
  }, [loadShares]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Quick share"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card stack-md">
        <div className="modal-header">
          <div>
            <h2>Fast Share — {document.title}</h2>
            <p className="muted small mono">{document.originalFilename}</p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={onClose}
            aria-label="Close modal"
          >
            Close
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {status && <div className="alert alert-success">{status}</div>}

        {loading ? (
          <p className="muted">Loading current shares…</p>
        ) : (
          <QuickSharePanel
            documentId={document.id}
            shares={shares}
            onUpdated={loadShares}
            onStatus={(msg) => {
              setError(null);
              setStatus(msg);
            }}
            onError={(msg) => {
              setStatus(null);
              setError(msg);
            }}
          />
        )}
      </div>
    </div>
  );
}
