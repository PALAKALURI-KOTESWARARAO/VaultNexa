import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  api,
  ApiError,
  type AuditLogEntry,
  type AuditVerification,
  type DocumentItem,
  type DocumentShare,
} from '../api/client';
import { AuditTable } from '../components/AuditTable';
import { DocumentMessages } from '../components/DocumentMessages';
import { DocumentPreview } from '../components/DocumentPreview';
import { QuickSharePanel } from '../components/QuickSharePanel';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [doc, setDoc] = useState<DocumentItem | null>(null);
  const [shares, setShares] = useState<DocumentShare[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [verification, setVerification] = useState<AuditVerification | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadMetadataAndAudit = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const meta = await api.getDocument(id);
      setDoc(meta.document);
      setShares(meta.shares ?? []);
      setCanManage(meta.canManage);

      if (meta.canManage) {
        const auditRes = await api.getDocumentAudit(id);
        setAuditLogs(auditRes.logs);
        setVerification(auditRes.verification);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to access document');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadMetadataAndAudit();
  }, [loadMetadataAndAudit]);

  const refreshAudit = useCallback(async () => {
    if (!id || !canManage) return;
    try {
      const auditRes = await api.getDocumentAudit(id);
      setAuditLogs(auditRes.logs);
      setVerification(auditRes.verification);
    } catch {
      // Ignore silent refresh error
    }
  }, [id, canManage]);

  async function handleDelete() {
    if (!id || !doc) return;
    if (!window.confirm(`Permanently delete "${doc.title}"? Audit records will be preserved.`)) {
      return;
    }
    try {
      await api.deleteDocument(id);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete document');
    }
  }

  if (loading) {
    return (
      <div className="container">
        <div className="card">Loading document workspace…</div>
      </div>
    );
  }

  if (error && !doc) {
    return (
      <div className="container stack-md">
        <div className="alert alert-error">{error}</div>
        <Link to="/" className="btn btn-secondary">
          Back to My Documents
        </Link>
      </div>
    );
  }

  if (!doc) return null;

  const canDownload = doc.myPermission === 'owner' || doc.myPermission === 'download';
  const canViewContent =
    doc.myPermission === 'owner' ||
    doc.myPermission === 'view' ||
    doc.myPermission === 'download';

  return (
    <div className="container stack-lg">
      <div className="breadcrumb">
        <Link to="/">&larr; Back to Document Vault</Link>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {actionMsg && <div className="alert alert-success">{actionMsg}</div>}

      <section className="card doc-hero-card">
        <div className="doc-header-clean">
          <div className="doc-title-group">
            <div className="doc-type-chip">{doc.mimeType}</div>
            <div>
              <h1>{doc.title}</h1>
              <div className="doc-meta-row">
                <span className="mono small">{doc.originalFilename}</span>
                <span>&middot;</span>
                <span>{formatBytes(doc.sizeBytes)}</span>
                <span>&middot;</span>
                <span>Owner: {doc.ownerName} ({doc.ownerEmail})</span>
                <span>&middot;</span>
                <span className="mono small" title={doc.sha256Hash}>
                  SHA-256: {doc.sha256Hash.slice(0, 12)}…
                </span>
              </div>
            </div>
          </div>

          <div className="doc-actions">
            <span
              className={`badge ${
                doc.myPermission === 'owner'
                  ? 'badge-owner'
                  : doc.myPermission === 'download'
                    ? 'badge-download'
                    : 'badge-view'
              }`}
            >
              {doc.myPermission === 'owner'
                ? 'Owner'
                : doc.myPermission === 'download'
                  ? 'View & Download'
                  : 'View Only'}
            </span>

            {canDownload && (
              <a
                href={`/api/documents/${doc.id}/download`}
                className="btn btn-primary"
                onClick={() => setTimeout(() => void refreshAudit(), 600)}
              >
                Download Original
              </a>
            )}

            {canManage && (
              <button type="button" className="btn btn-danger" onClick={handleDelete}>
                Delete
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="workspace-grid">
        <div className="workspace-main stack-lg">
          {canViewContent && (
            <section className="card reader-card">
              <div className="card-header">
                <div>
                  <h2>Document Reader</h2>
                  <p className="muted small">
                    Served with <code>no-store</code> cache control and sandboxed isolation.
                  </p>
                </div>
              </div>
              <DocumentPreview
                viewUrl={`/api/documents/${doc.id}/view`}
                mimeType={doc.mimeType}
                filename={doc.originalFilename}
                title={doc.title}
                onAccessError={(_status, msg) => setError(msg)}
              />
            </section>
          )}

          {canManage && (
            <section className="card stack-md">
              <div className="card-header">
                <h2>Document Audit Trail</h2>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => void refreshAudit()}
                >
                  Refresh Trail
                </button>
              </div>
              <AuditTable logs={auditLogs} verification={verification} />
            </section>
          )}
        </div>

        <aside className="workspace-sidebar stack-lg">
          {canManage && (
            <section className="card stack-md">
              <div className="card-header">
                <div>
                  <h2>Fast Sharing &amp; Access</h2>
                  <p className="muted small">
                    Grant, switch permissions, copy link, or revoke immediately.
                  </p>
                </div>
              </div>
              <QuickSharePanel
                documentId={doc.id}
                shares={shares}
                onUpdated={loadMetadataAndAudit}
                onStatus={(msg) => {
                  setError(null);
                  setActionMsg(msg);
                }}
                onError={(msg) => {
                  setActionMsg(null);
                  setError(msg);
                }}
              />
            </section>
          )}

          {canViewContent && (
            <section className="card">
              <DocumentMessages documentId={doc.id} />
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
