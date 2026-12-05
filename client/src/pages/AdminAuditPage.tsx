import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  ApiError,
  type AuditLogEntry,
  type AuditVerification,
} from '../api/client';
import { AuditTable } from '../components/AuditTable';

export function AdminAuditPage() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [verification, setVerification] = useState<AuditVerification | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="container stack-md">
      <div className="breadcrumb">
        <Link to="/">&larr; Back to My Documents</Link>
      </div>

      <section className="card stack-md">
        <div className="card-header">
          <div>
            <h1>Global Security Audit Trail</h1>
            <p className="muted small">
              System-wide append-only log across all accounts and documents.
            </p>
          </div>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => void load()}>
            Verify &amp; Refresh
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {loading ? (
          <p className="muted">Verifying hash chain and loading audit logs…</p>
        ) : (
          <AuditTable logs={logs} verification={verification} showDocumentColumn />
        )}
      </section>
    </div>
  );
}
