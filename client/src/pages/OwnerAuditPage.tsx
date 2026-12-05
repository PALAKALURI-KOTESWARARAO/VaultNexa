import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  ApiError,
  type AuditLogEntry,
  type AuditVerification,
} from '../api/client';
import { AuditTable } from '../components/AuditTable';

const ACTIONS = ['ALL', 'UPLOAD', 'SHARE', 'REVOKE', 'VIEW', 'DOWNLOAD', 'DELETE'] as const;

export function OwnerAuditPage() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [verification, setVerification] = useState<AuditVerification | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getMyDocumentsAudit();
      setLogs(res.logs);
      setVerification(res.verification);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load your audit trail');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (actionFilter !== 'ALL' && entry.action !== actionFilter) return false;
      if (!q) return true;
      return (
        entry.actor_email.toLowerCase().includes(q) ||
        (entry.document_title ?? '').toLowerCase().includes(q) ||
        (entry.target_email ?? '').toLowerCase().includes(q)
      );
    });
  }, [logs, actionFilter, search]);

  const uniqueDocs = useMemo(
    () => new Set(logs.map((l) => l.document_id).filter(Boolean)).size,
    [logs]
  );

  return (
    <div className="container stack-lg">
      <div className="dashboard-hero">
        <div className="dashboard-hero-copy">
          <span className="hero-kicker">Tamper-Evident Ledger</span>
          <h1 className="page-title">My Document Audit Trail</h1>
          <p className="muted small">
            Append-only, hash-chained history of every action across documents you own.
          </p>
        </div>
        <div className="doc-actions">
          <Link to="/" className="btn btn-sm btn-secondary">
            &larr; Back to Vault
          </Link>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void load()}>
            Verify &amp; Refresh
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card kpi-sapphire">
          <span className="kpi-label">Events on Your Docs</span>
          <strong className="kpi-value">{logs.length}</strong>
        </div>
        <div className="kpi-card kpi-indigo">
          <span className="kpi-label">Tracked Documents</span>
          <strong className="kpi-value">{uniqueDocs}</strong>
        </div>
        <div className="kpi-card kpi-teal">
          <span className="kpi-label">Ledger Integrity</span>
          <strong className={`kpi-value ${verification?.valid ? 'text-teal' : ''}`}>
            {verification ? (verification.valid ? 'Verified' : 'Alert') : '—'}
          </strong>
        </div>
      </div>

      <section className="card stack-md">
        <div className="toolbar-row">
          <div className="filter-pills" role="group" aria-label="Filter by action">
            {ACTIONS.map((act) => (
              <button
                key={act}
                type="button"
                className={`filter-pill ${actionFilter === act ? 'is-active' : ''}`}
                onClick={() => setActionFilter(act)}
              >
                {act}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="search-input"
            placeholder="Search actor, document, or recipient…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {loading ? (
          <p className="muted">Verifying hash chain and loading audit events…</p>
        ) : (
          <AuditTable logs={filteredLogs} verification={verification} showDocumentColumn />
        )}
      </section>
    </div>
  );
}
