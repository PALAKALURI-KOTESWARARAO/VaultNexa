import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  ApiError,
  type AuditLogEntry,
  type AuditVerification,
} from '../api/client';
import { AuditTable } from '../components/AuditTable';

const ACTIONS = [
  'ALL',
  'LOGIN',
  'LOGIN_FAILED',
  'UPLOAD',
  'SHARE',
  'REVOKE',
  'VIEW',
  'DOWNLOAD',
  'DELETE',
] as const;

export function AdminAuditPage() {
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
      const res = await api.getGlobalAudit();
      setLogs(res.logs);
      setVerification(res.verification);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load global audit log');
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

  const failedLogins = useMemo(
    () => logs.filter((l) => l.action === 'LOGIN_FAILED').length,
    [logs]
  );
  const revocations = useMemo(
    () => logs.filter((l) => l.action === 'REVOKE').length,
    [logs]
  );

  return (
    <div className="container stack-lg">
      <div className="dashboard-hero">
        <div className="dashboard-hero-copy">
          <span className="hero-kicker">Administrator Governance</span>
          <h1 className="page-title">Global Security Audit Trail</h1>
          <p className="muted small">
            System-wide append-only ledger across all users, sessions, and documents.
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

      <div className="kpi-grid kpi-grid-4">
        <div className="kpi-card kpi-sapphire">
          <span className="kpi-label">Total Ledger Entries</span>
          <strong className="kpi-value">{verification?.totalEntries ?? logs.length}</strong>
        </div>
        <div className="kpi-card kpi-teal">
          <span className="kpi-label">Chain Verification</span>
          <strong className={`kpi-value ${verification?.valid ? 'text-teal' : ''}`}>
            {verification ? (verification.valid ? 'Verified' : 'Tamper Alert') : '—'}
          </strong>
        </div>
        <div className="kpi-card kpi-indigo">
          <span className="kpi-label">Revocations</span>
          <strong className="kpi-value">{revocations}</strong>
        </div>
        <div className="kpi-card kpi-sky">
          <span className="kpi-label">Failed Logins</span>
          <strong className="kpi-value">{failedLogins}</strong>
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
            placeholder="Search actor, document, or target…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {loading ? (
          <p className="muted">Verifying hash chain and loading audit logs…</p>
        ) : (
          <AuditTable logs={filteredLogs} verification={verification} showDocumentColumn />
        )}
      </section>
    </div>
  );
}
