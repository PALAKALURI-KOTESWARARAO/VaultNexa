import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, type DocumentItem } from '../api/client';
import { QuickShareModal } from '../components/QuickShareModal';
import { maybeOptimizeImage } from '../utils/imageOptimizer';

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

  const [tab, setTab] = useState<'all' | 'owned' | 'shared'>('all');
  const [search, setSearch] = useState('');

  const [title, setTitle] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [previewThumb, setPreviewThumb] = useState<string | null>(null);
  const [optimizeImages, setOptimizeImages] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  const loadDocuments = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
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
    void loadDocuments(true);
    const timer = setInterval(() => {
      void loadDocuments(false);
    }, 10000);
    return () => clearInterval(timer);
  }, [loadDocuments]);

  useEffect(() => {
    const single = files.length === 1 ? files[0] : null;
    if (!single || !single.type.startsWith('image/')) {
      setPreviewThumb(null);
      return;
    }
    const url = URL.createObjectURL(single);
    setPreviewThumb(url);
    return () => URL.revokeObjectURL(url);
  }, [files]);

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (files.length === 0) {
      setError('Please choose at least one file or folder to upload.');
      return;
    }
    setError(null);
    setStatusMsg(null);
    setUploading(true);
    setUploadProgress(0);
    try {
      const uploadedDocs: DocumentItem[] = [];
      let optimizedSummary = '';
      const totalFiles = files.length;

      for (let i = 0; i < totalFiles; i++) {
        const current = files[i];
        const prefix = totalFiles > 1 ? `[${i + 1}/${totalFiles}] ` : '';
        let fileToSend = current;
        if (optimizeImages && current.type.startsWith('image/')) {
          setUploadStage(`${prefix}Optimizing image…`);
          const opt = await maybeOptimizeImage(current, true);
          fileToSend = opt.file;
          if (opt.wasOptimized && totalFiles === 1) {
            optimizedSummary = ` · optimized ${formatBytes(opt.originalBytes)} → ${formatBytes(opt.finalBytes)}`;
          }
        }

        setUploadStage(`${prefix}Encrypting & uploading…`);
        const fd = new FormData();
        fd.append('file', fileToSend);
        const relPath =
          (current as File & { webkitRelativePath?: string }).webkitRelativePath || current.name;
        if (totalFiles === 1) {
          if (title.trim()) {
            fd.append('title', title.trim());
          }
        } else {
          const itemTitle = title.trim() ? `${title.trim()}/${relPath}` : relPath;
          fd.append('title', itemTitle.slice(0, 180));
        }

        const res = await api.uploadDocumentWithProgress(fd, (pct) => {
          const overall = Math.round(((i + pct / 100) / totalFiles) * 100);
          setUploadProgress(overall);
          if (pct >= 100) {
            setUploadStage(`${prefix}Securing in vault…`);
          }
        });
        uploadedDocs.push(res.document);
      }

      setTitle('');
      setFiles([]);
      const fileInput = document.getElementById('vault-file-input') as HTMLInputElement | null;
      if (fileInput) fileInput.value = '';
      if (folderInputRef.current) folderInputRef.current.value = '';

      if (uploadedDocs.length === 1) {
        setStatusMsg(
          `Uploaded "${uploadedDocs[0].title}" (private by default${optimizedSummary}).`
        );
      } else {
        setStatusMsg(
          `Uploaded ${uploadedDocs.length} files (all private by default until shared).`
        );
      }
      const newIds = new Set(uploadedDocs.map((d) => d.id));
      setOwned((prev) => [...uploadedDocs.reverse(), ...prev.filter((d) => !newIds.has(d.id))]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      setUploadStage(null);
      setUploadProgress(0);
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

  const filteredOwned = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return owned;
    return owned.filter(
      (d) =>
        d.title.toLowerCase().includes(q) || d.originalFilename.toLowerCase().includes(q)
    );
  }, [owned, search]);

  const filteredShared = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return shared;
    return shared.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.originalFilename.toLowerCase().includes(q) ||
        d.ownerEmail.toLowerCase().includes(q)
    );
  }, [shared, search]);

  const totalSharesGranted = useMemo(
    () => owned.reduce((acc, d) => acc + (d.activeShareCount ?? 0), 0),
    [owned]
  );
  const totalMessages = useMemo(
    () =>
      owned.reduce((acc, d) => acc + (d.messageCount ?? 0), 0) +
      shared.reduce((acc, d) => acc + (d.messageCount ?? 0), 0),
    [owned, shared]
  );

  return (
    <div className="container stack-lg">
      <div className="dashboard-hero">
        <div className="dashboard-hero-left">
          <img
            src="/trustvault-model.jpg"
            alt="TrustVault Vault Emblem"
            className="hero-model-thumb"
          />
          <div className="dashboard-hero-copy">
            <span className="hero-kicker">VaultNexa · TrustVault</span>
            <h1 className="page-title">Document Vault</h1>
            <p className="muted small">
              Upload private files, share with scoped permissions, exchange messages, and inspect server-verified trails.
            </p>
          </div>
        </div>
        <div className="doc-actions">
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => void loadDocuments(false)}
          >
            Refresh Vault
          </button>
          <Link to="/audit" className="btn btn-sm btn-secondary">
            View My Audit Trail &rarr;
          </Link>
        </div>
      </div>

      <div className="kpi-grid kpi-grid-4">
        <div className="kpi-card kpi-sapphire">
          <span className="kpi-label">Owned Documents</span>
          <strong className="kpi-value">{owned.length}</strong>
        </div>
        <div className="kpi-card kpi-teal">
          <span className="kpi-label">Shared With Me</span>
          <strong className="kpi-value">{shared.length}</strong>
        </div>
        <div className="kpi-card kpi-indigo">
          <span className="kpi-label">Active Shares Granted</span>
          <strong className="kpi-value">{totalSharesGranted}</strong>
        </div>
        <div className="kpi-card kpi-sky">
          <span className="kpi-label">Vault Messages</span>
          <strong className="kpi-value">{totalMessages}</strong>
        </div>
      </div>

      <section className="card upload-card">
        <div className="card-header">
          <div>
            <h2>Upload Confidential Document</h2>
            <p className="muted small">
              Private by default — unreachable until you grant explicit view or download access (max 25 MB).
            </p>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {statusMsg && <div className="alert alert-success">{statusMsg}</div>}

        <form onSubmit={handleUpload} className="stack-md">
          <div className="upload-form">
            <input
              type="text"
              placeholder="Document or folder title (optional)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={180}
            />
            <input
              id="vault-file-input"
              type="file"
              multiple
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
            <input
              id="vault-folder-input"
              ref={folderInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
            <label htmlFor="vault-folder-input" className="btn btn-secondary">
              Choose Folder
            </label>
            <button type="submit" className="btn btn-primary" disabled={uploading}>
              {uploading ? (uploadStage ?? 'Uploading…') : 'Upload to Vault'}
            </button>
          </div>

          <div className="upload-options-row">
            {files.length === 1 && (
              <div className="selected-file-pill">
                {previewThumb && (
                  <img src={previewThumb} alt="Selected preview" className="thumb-mini" />
                )}
                <span className="mono small">{files[0].name}</span>
                <span className="muted small">({formatBytes(files[0].size)})</span>
              </div>
            )}
            {files.length > 1 && (
              <div className="selected-file-pill">
                <span className="mono small">{files.length} files selected</span>
                <span className="muted small">
                  ({formatBytes(files.reduce((sum, f) => sum + f.size, 0))})
                </span>
              </div>
            )}

            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={optimizeImages}
                onChange={(e) => setOptimizeImages(e.target.checked)}
              />
              <span>Fast-optimize large gallery images (&gt;1.2 MB) before upload</span>
            </label>
          </div>

          {uploading && (
            <div className="upload-progress-wrap" aria-live="polite">
              <div className="upload-progress-bar">
                <div
                  className="upload-progress-fill"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
              <span className="small muted">
                {uploadStage} ({uploadProgress}%)
              </span>
            </div>
          )}
        </form>
      </section>

      <div className="toolbar-row">
        <div className="filter-pills" role="tablist" aria-label="Document view filter">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'all'}
            className={`filter-pill ${tab === 'all' ? 'is-active' : ''}`}
            onClick={() => setTab('all')}
          >
            All ({owned.length + shared.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'owned'}
            className={`filter-pill ${tab === 'owned' ? 'is-active' : ''}`}
            onClick={() => setTab('owned')}
          >
            My Documents ({owned.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'shared'}
            className={`filter-pill ${tab === 'shared' ? 'is-active' : ''}`}
            onClick={() => setTab('shared')}
          >
            Shared With Me ({shared.length})
          </button>
        </div>
        <input
          type="text"
          className="search-input"
          placeholder="Search documents by title, filename, or owner…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {tab !== 'shared' && (
      <section className="card card-accent-sapphire">
        <div className="card-header">
          <h2>My Documents ({filteredOwned.length})</h2>
          <span className="badge badge-owner">Private by default</span>
        </div>

        {loading ? (
          <p className="muted">Loading vault…</p>
        ) : filteredOwned.length === 0 ? (
          <p className="empty-state">
            {owned.length === 0
              ? "You haven't uploaded any documents yet."
              : 'No owned documents match your search.'}
          </p>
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
                {filteredOwned.map((doc) => (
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
      )}

      {tab !== 'owned' && (
      <section className="card card-accent-teal">
        <div className="card-header">
          <h2>Shared With Me ({filteredShared.length})</h2>
          <span className="badge badge-download">Server-enforced permissions</span>
        </div>

        {loading ? (
          <p className="muted">Loading shared documents…</p>
        ) : filteredShared.length === 0 ? (
          <p className="empty-state">
            {shared.length === 0
              ? 'No documents are currently shared with you.'
              : 'No shared documents match your search.'}
          </p>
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
                {filteredShared.map((doc) => (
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
                      <Link
                        to={`/documents/${doc.id}`}
                        className={`btn btn-sm ${
                          doc.myPermission === 'view' ? 'btn-primary' : 'btn-secondary'
                        }`}
                      >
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
      )}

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
