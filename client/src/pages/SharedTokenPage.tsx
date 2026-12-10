import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, type DocumentItem } from '../api/client';
import { DocumentMessages } from '../components/DocumentMessages';
import { DocumentPreview } from '../components/DocumentPreview';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SharedTokenPage() {
  const { token } = useParams<{ token: string }>();
  const [doc, setDoc] = useState<DocumentItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessError, setAccessError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!token) {
        setAccessError('Missing share token.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setAccessError(null);
      try {
        const res = await api.getShareTokenMeta(token);
        if (active) {
          setDoc(res.document);
        }
      } catch (err) {
        if (active) {
          setAccessError(
            err instanceof ApiError ? err.message : 'Share link is invalid or has been revoked'
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [token]);

  if (loading) {
    return (
      <div className="container">
        <div className="card">Verifying share link with server…</div>
      </div>
    );
  }

  if (accessError || !doc || !token) {
    return (
      <div className="container stack-md">
        <div className="alert alert-error">
          {accessError ?? 'Share link is invalid or has been revoked.'}
        </div>
        <Link to="/" className="btn btn-secondary">
          &larr; Back to Document Vault
        </Link>
      </div>
    );
  }

  const canDownload = doc.myPermission === 'download';

  return (
    <div className="container stack-lg">
      <div className="breadcrumb">
        <Link to="/">&larr; Back to Document Vault</Link>
      </div>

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
                <span>Shared by {doc.ownerName} ({doc.ownerEmail})</span>
              </div>
            </div>
          </div>

          <div className="doc-actions">
            <span className={`badge ${canDownload ? 'badge-download' : 'badge-view'}`}>
              {canDownload ? 'View & Download' : 'View Only'}
            </span>
            {canDownload && (
              <a
                href={`/api/documents/shared-token/${encodeURIComponent(token)}/download`}
                className="btn btn-primary"
              >
                Download Original
              </a>
            )}
          </div>
        </div>
      </section>

      <div className="workspace-grid">
        <div className="workspace-main">
          <section className="card reader-card">
            <div className="card-header">
              <div>
                <h2>Shared Document Reader</h2>
                <p className="muted small">
                  Validated live against your account and active share status.
                </p>
              </div>
            </div>
            <DocumentPreview
              viewUrl={`/api/documents/shared-token/${encodeURIComponent(token)}/view`}
              mimeType={doc.mimeType}
              filename={doc.originalFilename}
              title={doc.title}
              onAccessError={(_status, msg) => setAccessError(msg)}
            />
          </section>
        </div>

        <aside className="workspace-sidebar">
          <section className="card">
            <DocumentMessages documentId={doc.id} />
          </section>
        </aside>
      </div>
    </div>
  );
}
