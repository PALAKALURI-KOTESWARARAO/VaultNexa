import type { AuditLogEntry, AuditVerification } from '../api/client';

interface AuditTableProps {
  logs: AuditLogEntry[];
  verification?: AuditVerification | null;
  showDocumentColumn?: boolean;
}

export function AuditTable({
  logs,
  verification,
  showDocumentColumn = false,
}: AuditTableProps) {
  return (
    <div className="audit-section">
      {verification && (
        <div
          className={`chain-banner ${verification.valid ? 'chain-valid' : 'chain-broken'}`}
        >
          <span>
            {verification.valid
              ? `Tamper-Evident Hash Chain Verified (${verification.totalEntries} immutable entries)`
              : `Hash Chain Integrity Alert at seq #${verification.brokenAtSeq}: ${verification.reason}`}
          </span>
          <span className="muted">Append-only · DB Trigger Protected</span>
        </div>
      )}

      {logs.length === 0 ? (
        <p className="empty-state">No audit events recorded yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Seq</th>
                <th>When (UTC)</th>
                <th>Actor</th>
                <th>Action</th>
                {showDocumentColumn && <th>Document</th>}
                <th>Target / Details</th>
                <th>Entry Hash</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((entry) => (
                <tr key={entry.id}>
                  <td className="mono">#{entry.seq}</td>
                  <td className="mono nowrap">
                    {new Date(entry.created_at).toISOString().replace('T', ' ').slice(0, 19)}
                  </td>
                  <td>{entry.actor_email}</td>
                  <td>
                    <span className={`badge action-${entry.action.toLowerCase()}`}>
                      {entry.action}
                    </span>
                  </td>
                  {showDocumentColumn && (
                    <td>{entry.document_title ?? entry.document_id ?? '—'}</td>
                  )}
                  <td className="small">
                    {entry.target_email ? `target: ${entry.target_email}` : ''}
                    {entry.details && Object.keys(entry.details).length > 0
                      ? ` ${JSON.stringify(entry.details)}`
                      : entry.target_email
                        ? ''
                        : '—'}
                  </td>
                  <td className="mono small" title={entry.entry_hash}>
                    {entry.entry_hash.slice(0, 12)}…
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
