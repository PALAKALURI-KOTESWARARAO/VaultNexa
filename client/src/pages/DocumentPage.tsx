import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  api,
  ApiError,
  type AuditLogEntry,
  type AuditVerification,
  type DocumentItem,
  type DocumentShare,
  type SharePermission,
} from '../api/client';
import { AuditTable } from '../components/AuditTable';
import { DocumentPreview } from '../components/DocumentPreview';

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

  const [shareEmail, setShareEmail] = useState('');
  const [sharePermission, setSharePermission] = useState<SharePermission>('view');
  const [sharing, setSharing] = useState(false);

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

  async function handleShare(e: FormEvent) {
    e.preventDefault();
    if (!id) return;
    setError(null);
    setActionMsg(null);
    setSharing(true);
    try {
      const res = await api.shareDocument(id, {
        email: shareEmail,
        permission: sharePermission,
      });
      setShareEmail('');
      setActionMsg(
        `Granted ${res.share.permission} access to ${res.share.sharedWithEmail}.`
      );
      await loadMetadataAndAudit();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to share document');
    } finally {
      setSharing(false);
    }
  }

  async function handleRevoke(targetUserId: string, email: string) {
    if (!id) return;
    setError(null);
    setActionMsg(null);
    try {
      await api.revokeShare(id, targetUserId);
      setActionMsg(`Revoked access for ${email}. Effective immediately.`);
      await loadMetadataAndAudit();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke access');
    }
  }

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

  function copyShareLink(shareToken: string) {
    const link = `${window.location.origin}/shared/${shareToken}`;
    void navigator.clipboard.writeText(link);
    setActionMsg(`Copied share link (${link}). Note: only works for the granted user while unrevoked.`);
  }

  if (loading) {
    return (
      <div className="container">
        <div className="card">Loading document…</div>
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
  const canViewContent = doc.myPermission === 'owner' || doc.myPermission === 'view' || doc.myPermission === 'download';

  return (
    <div className="container stack-lg">
      <div className="breadcrumb">
        <Link to="/">&larr; Back to My Documents</Link>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {actionMsg && <div className="alert alert-success">{actionMsg}</div>}

      <section className="card">
        <div className="doc-header">
          <div>
            <h1>{doc.title}</h1>
            <p className="muted small">
              File: <span className="mono">{doc.originalFilename}</span> &middot;{' '}
              {doc.mimeType} &middot; {doc.sizeBytes.toLocaleString()} bytes &middot; Owner:{' '}
              {doc.ownerEmail}
            </p>
            <p className="muted small mono">SHA-256: {doc.sha256Hash}</p>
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
              Permission: {doc.myPermission}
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
                Delete Document
              </button>
            )}
          </div>
        </div>

        {canViewContent && (
          <div className="preview-container">
            <DocumentPreview
              viewUrl={`/api/documents/${doc.id}/view`}
              mimeType={doc.mimeType}
              title={doc.title}
              onAccessError={(_status, msg) => setError(msg)}
            />
          </div>
        )}
      </section>

      {canManage && (
        <section className="card stack-md">
          <div className="card-header">
            <h2>Share &amp; Access Control</h2>
            <span className="muted small">Only the owner or admin can grant or revoke access</span>
          </div>

          <form onSubmit={handleShare} className="share-form">
            <input
              type="email"
              required
              placeholder="Colleague email address"
              value={shareEmail}
              onChange={(e) => setShareEmail(e.target.value)}
            />
            <select
              value={sharePermission}
              onChange={(e) => setSharePermission(e.target.value as SharePermission)}
            >
              <option value="view">View only (no download)</option>
              <option value="download">View &amp; Download</option>
            </select>
            <button type="submit" className="btn btn-primary" disabled={sharing}>
              {sharing ? 'Sharing…' : 'Grant Access'}
            </button>
          </form>

          {shares.length === 0 ? (
            <p className="empty-state">
              This document is private. No colleagues currently have access.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Colleague</th>
                    <th>Permission</th>
                    <th>Granted</th>
                    <th className="actions-col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {shares.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <strong>{s.sharedWithName}</strong>{' '}
                        <span className="muted small">({s.sharedWithEmail})</span>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            s.permission === 'download' ? 'badge-download' : 'badge-view'
                          }`}
                        >
                          {s.permission}
                        </span>
                      </td>
                      <td className="mono small">
                        {new Date(s.createdAt).toLocaleString()}
                      </td>
                      <td className="actions-cell">
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          onClick={() => copyShareLink(s.shareToken)}
                        >
                          Copy Share Link
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => handleRevoke(s.sharedWithUserId, s.sharedWithEmail)}
                        >
                          Revoke Immediately
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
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
  );
}
