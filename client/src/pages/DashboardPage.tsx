import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, type DocumentItem } from '../api/client';
import { QuickShareModal } from '../components/QuickShareModal';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DashboardPage() {
  const [owned, setOwned] = useState<DocumentItem[]>([]);
  const [shared, setShared] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [quickShareDoc, setQuickShareDoc] = useState<DocumentItem | null>(null);

  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ownedRes, sharedRes] = await Promise.all([api.listOwned(), api.listShared()]);
      setOwned(ownedRes.documents);
      setShared(sharedRes.documents);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load documents');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Please choose a file to upload.');
      return;
    }
    setError(null);
    setStatusMsg(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (title.trim()) {
        fd.append('title', title.trim());
      }
      const res = await api.uploadDocument(fd);
      setTitle('');
      setFile(null);
      const fileInput = document.getElementById('vault-file-input') as HTMLInputElement | null;
      if (fileInput) fileInput.value = '';
      setStatusMsg(`Uploaded "${res.document.title}" (private by default).`);
      await loadDocuments();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(doc: DocumentItem) {
    if (!window.confirm(`Delete "${doc.title}"? Its audit history will remain intact.`)) {
      return;
    }
    setError(null);
    setStatusMsg(null);
    try {
      await api.deleteDocument(doc.id);
      setStatusMsg(`Deleted "${doc.title}".`);
      await loadDocuments();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
    }
  }

  return (
    <div className="container stack-lg">
      <div className="page-intro">
        <div>
          <h1 className="page-title">Document Vault</h1>
          <p className="muted small">
            Upload private files, manage recipient permissions, and inspect server-verified shares.
          </p>
        </div>
      </div>

      <section className="card upload-card">
        <div className="card-header">
          <div>
            <h2>Upload Confidential Document</h2>
            <p className="muted small">
              Private by default — unreachable until you grant explicit view or download access (max 10 MB).
            </p>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {statusMsg && <div className="alert alert-success">{statusMsg}</div>}

        <form onSubmit={handleUpload} className="upload-form">
          <input
            type="text"
            placeholder="Document title (optional, defaults to filename)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={180}
          />
          <input
            id="vault-file-input"
            type="file"
            required
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <button type="submit" className="btn btn-primary" disabled={uploading}>
            {uploading ? 'Uploading…' : 'Upload to Vault'}
          </button>
        </form>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>My Documents ({owned.length})</h2>
          <span className="muted small">Documents you own</span>
        </div>

        {loading ? (
          <p className="muted">Loading vault…</p>
        ) : owned.length === 0 ? (
          <p className="empty-state">You haven&apos;t uploaded any documents yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>File</th>
                  <th>Size</th>
                  <th>Active Shares</th>
                  <th>Uploaded</th>
                  <th className="actions-col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {owned.map((doc) => (
                  <tr key={doc.id}>
                    <td>
                      <Link to={`/documents/${doc.id}`} className="doc-link">
                        {doc.title}
                      </Link>
                    </td>
                    <td className="mono small">{doc.originalFilename}</td>
                    <td className="nowrap">{formatBytes(doc.sizeBytes)}</td>
                    <td>
                      <div className="pill-row">
                        <span className="badge badge-neutral">
                          {doc.activeShareCount ?? 0} shared
                        </span>
                        {(doc.messageCount ?? 0) > 0 && (
                          <span className="badge badge-owner">
                            {doc.messageCount} msgs
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="mono small nowrap">
                      {new Date(doc.createdAt).toLocaleDateString()}
                    </td>
                    <td className="actions-cell">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => setQuickShareDoc(doc)}
                      >
                        Quick Share
                      </button>
                      <Link to={`/documents/${doc.id}`} className="btn btn-sm btn-secondary">
                        Open &amp; Messages
                      </Link>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => handleDelete(doc)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Shared With Me ({shared.length})</h2>
          <span className="muted small">Access enforced live on the server</span>
        </div>

        {loading ? (
          <p className="muted">Loading shared documents…</p>
        ) : shared.length === 0 ? (
          <p className="empty-state">No documents are currently shared with you.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Owner</th>
                  <th>Permission</th>
                  <th>Size</th>
                  <th className="actions-col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shared.map((doc) => (
                  <tr key={doc.id}>
                    <td>
                      <Link to={`/documents/${doc.id}`} className="doc-link">
                        {doc.title}
                      </Link>
                    </td>
                    <td>{doc.ownerEmail}</td>
                    <td>
                      <span
                        className={`badge ${
                          doc.myPermission === 'download' ? 'badge-download' : 'badge-view'
                        }`}
                      >
                        {doc.myPermission === 'download' ? 'View & Download' : 'View Only'}
                      </span>
                    </td>
                    <td className="nowrap">{formatBytes(doc.sizeBytes)}</td>
                    <td className="actions-cell">
                      {(doc.messageCount ?? 0) > 0 && (
                        <span className="badge badge-owner">
                          {doc.messageCount} msgs
                        </span>
                      )}
                      <Link to={`/documents/${doc.id}`} className="btn btn-sm btn-secondary">
                        View &amp; Message
                      </Link>
                      {doc.myPermission === 'download' && (
                        <a
                          href={`/api/documents/${doc.id}/download`}
                          className="btn btn-sm btn-primary"
                        >
                          Download
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {quickShareDoc && (
        <QuickShareModal
          document={quickShareDoc}
          onClose={() => setQuickShareDoc(null)}
          onChanged={loadDocuments}
        />
      )}
    </div>
  );
}
