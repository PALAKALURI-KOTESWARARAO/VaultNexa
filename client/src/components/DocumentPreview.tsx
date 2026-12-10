import { useEffect, useRef, useState } from 'react';
import { parseArchivePreview, type ArchivePreviewResult } from '../utils/archivePreview';

interface DocumentPreviewProps {
  viewUrl: string;
  mimeType: string;
  filename?: string;
  title: string;
  onAccessError?: (status: number, message: string) => void;
}

interface PreviewPayload {
  kind: 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'archive' | 'sandboxed' | 'binary';
  text?: string;
  objectUrl?: string;
  archive?: ArchivePreviewResult;
  sizeBytes: number;
}

// Deduplicates rapid double-mount fetches (e.g. React StrictMode) so a single page open
// records exactly one VIEW audit entry.
const inFlightViews = new Map<
  string,
  Promise<{ status: number; buffer?: ArrayBuffer; contentType?: string; error?: string }>
>();

async function fetchViewOnce(
  url: string
): Promise<{ status: number; buffer?: ArrayBuffer; contentType?: string; error?: string }> {
  const existing = inFlightViews.get(url);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { status: res.status, error: body.error ?? 'Access denied' };
    }
    const buffer = await res.arrayBuffer();
    const contentType = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    return { status: res.status, buffer, contentType };
  })();

  inFlightViews.set(url, promise);
  setTimeout(() => inFlightViews.delete(url), 400);
  return promise;
}

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'csv',
  'tsv',
  'json',
  'xml',
  'log',
  'yaml',
  'yml',
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'java',
  'c',
  'cpp',
  'h',
  'go',
  'rs',
  'css',
  'scss',
  'sql',
  'sh',
  'ini',
  'env',
  'toml',
]);

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'ico']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'ogv', 'mov', 'm4v']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'docx', 'xlsx', 'pptx', 'odt']);

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function classifyMime(mimeType: string, filename?: string): PreviewPayload['kind'] {
  const lower = mimeType.toLowerCase();
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';

  if (lower === 'image/svg+xml' || lower === 'text/html' || ext === 'svg' || ext === 'html' || ext === 'htm') {
    return 'sandboxed';
  }
  if (
    lower === 'application/pdf' ||
    ((lower === 'application/octet-stream' || !lower) && ext === 'pdf')
  ) {
    return 'pdf';
  }
  if (
    (lower.startsWith('text/') && lower !== 'text/html') ||
    lower === 'application/json' ||
    lower === 'application/xml' ||
    lower === 'application/javascript' ||
    lower === 'application/typescript' ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    return 'text';
  }
  if (
    (lower.startsWith('image/') && lower !== 'image/svg+xml') ||
    IMAGE_EXTENSIONS.has(ext)
  ) {
    return 'image';
  }
  if (lower.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
    return 'video';
  }
  if (lower.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) {
    return 'audio';
  }
  if (
    lower === 'application/zip' ||
    lower === 'application/x-zip-compressed' ||
    lower.includes('openxmlformats-officedocument') ||
    lower.includes('opendocument.text') ||
    ARCHIVE_EXTENSIONS.has(ext)
  ) {
    return 'archive';
  }
  return 'binary';
}

function resolveBlobMime(effectiveMime: string, filename: string | undefined, kind: PreviewPayload['kind']): string {
  const lower = effectiveMime.toLowerCase();
  if (lower && lower !== 'application/octet-stream') {
    return lower;
  }
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'image') {
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext) return `image/${ext}`;
    return 'image/png';
  }
  if (kind === 'video') {
    if (ext === 'webm') return 'video/webm';
    if (ext === 'ogv') return 'video/ogg';
    return 'video/mp4';
  }
  if (kind === 'audio') {
    if (ext === 'wav') return 'audio/wav';
    if (ext === 'ogg' || ext === 'oga') return 'audio/ogg';
    return 'audio/mpeg';
  }
  return lower || 'application/octet-stream';
}

export function DocumentPreview({
  viewUrl,
  mimeType,
  filename,
  title,
  onAccessError,
}: DocumentPreviewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imgDecodeFailed, setImgDecodeFailed] = useState(false);
  const [payload, setPayload] = useState<PreviewPayload | null>(null);
  const onAccessErrorRef = useRef(onAccessError);
  onAccessErrorRef.current = onAccessError;

  useEffect(() => {
    let active = true;
    let createdUrl: string | undefined;

    async function load() {
      setLoading(true);
      setError(null);
      setImgDecodeFailed(false);
      try {
        const res = await fetchViewOnce(viewUrl);
        if (!active) return;
        if (res.status !== 200 || !res.buffer) {
          const msg = res.error ?? 'Unable to view document';
          setError(msg);
          onAccessErrorRef.current?.(res.status, msg);
          return;
        }

        const effectiveMime =
          mimeType === 'auto' ? (res.contentType ?? 'application/octet-stream') : mimeType;
        const kind = classifyMime(effectiveMime, filename);
        if (kind === 'text') {
          const text = new TextDecoder().decode(res.buffer);
          setPayload({ kind, text, sizeBytes: res.buffer.byteLength });
        } else if (kind === 'archive') {
          try {
            const archive = await parseArchivePreview(res.buffer, filename, effectiveMime);
            if (!active) return;
            setPayload({ kind: 'archive', archive, sizeBytes: res.buffer.byteLength });
          } catch {
            if (!active) return;
            setPayload({ kind: 'binary', sizeBytes: res.buffer.byteLength });
          }
        } else if (
          kind === 'image' ||
          kind === 'pdf' ||
          kind === 'video' ||
          kind === 'audio' ||
          kind === 'sandboxed'
        ) {
          const blobType = resolveBlobMime(effectiveMime, filename, kind);
          const blob = new Blob([res.buffer], { type: blobType });
          createdUrl = URL.createObjectURL(blob);
          setPayload({ kind, objectUrl: createdUrl, sizeBytes: res.buffer.byteLength });
        } else {
          setPayload({ kind: 'binary', sizeBytes: res.buffer.byteLength });
        }
      } catch {
        if (active) {
          setError('Network error while loading document preview');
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
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [viewUrl, mimeType, filename]);

  if (loading) {
    return <div className="preview-box muted">Loading secure preview…</div>;
  }

  if (error) {
    return <div className="alert alert-error">{error}</div>;
  }

  if (!payload) {
    return null;
  }

  if (payload.kind === 'text') {
    return <pre className="preview-text">{payload.text}</pre>;
  }

  if (payload.kind === 'image' && payload.objectUrl) {
    if (imgDecodeFailed) {
      return (
        <div className="preview-box">
          <p>
            Image received ({formatBytesShort(payload.sizeBytes)}, <code>{mimeType}</code>), but your browser cannot decode this image codec inline.
          </p>
          <p className="muted small">
            Try uploading as JPEG, PNG, or WebP (or enable the Vault image optimizer on upload) for universal inline viewing.
          </p>
        </div>
      );
    }
    return (
      <div className="preview-media">
        <img
          src={payload.objectUrl}
          alt={title}
          className="preview-img"
          onError={() => setImgDecodeFailed(true)}
        />
      </div>
    );
  }

  if (payload.kind === 'video' && payload.objectUrl) {
    return (
      <div className="preview-media">
        <video
          src={payload.objectUrl}
          controls
          controlsList="nodownload"
          disablePictureInPicture
          onContextMenu={(e) => e.preventDefault()}
          className="preview-img"
          style={{ width: '100%', maxHeight: '72vh', background: '#000' }}
        />
      </div>
    );
  }

  if (payload.kind === 'audio' && payload.objectUrl) {
    return (
      <div className="preview-box">
        <p className="small muted" style={{ marginBottom: '0.65rem' }}>
          Streaming protected audio ({formatBytesShort(payload.sizeBytes)})
        </p>
        <audio
          src={payload.objectUrl}
          controls
          controlsList="nodownload"
          onContextMenu={(e) => e.preventDefault()}
          style={{ width: '100%' }}
        />
      </div>
    );
  }

  if (payload.kind === 'archive' && payload.archive) {
    const { format, entries, extractedText, warnings } = payload.archive;
    const formatLabels: Record<typeof format, string> = {
      docx: 'Word Document (.docx)',
      xlsx: 'Excel Workbook (.xlsx)',
      pptx: 'PowerPoint Deck (.pptx)',
      odt: 'OpenDocument Text (.odt)',
      zip: 'Folder / ZIP Archive',
    };
    const fileEntries = entries.filter((e) => !e.isDir);
    return (
      <div className="preview-archive">
        <div className="preview-box" style={{ marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong>{formatLabels[format]}</strong>
            <span className="muted small">
              {fileEntries.length} {fileEntries.length === 1 ? 'file' : 'files'} · {formatBytesShort(payload.sizeBytes)}
            </span>
          </div>
          {warnings.map((w) => (
            <p key={w} className="muted small" style={{ marginTop: '0.4rem' }}>
              {w}
            </p>
          ))}
        </div>

        {extractedText ? (
          <pre className="preview-text" style={{ marginBottom: format === 'zip' ? '0.75rem' : 0 }}>
            {extractedText}
          </pre>
        ) : (
          format !== 'zip' && (
            <div className="preview-box muted small" style={{ marginBottom: '0.75rem' }}>
              No extractable text found in this document.
            </div>
          )
        )}

        {(format === 'zip' || !extractedText) && entries.length > 0 && (
          <div className="preview-box">
            <p className="small muted" style={{ marginBottom: '0.5rem', fontWeight: 600 }}>
              Contents inside {filename || title}:
            </p>
            <div style={{ maxHeight: '280px', overflowY: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Path</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.slice(0, 200).map((entry) => (
                    <tr key={entry.name}>
                      <td className="mono small">{entry.name}</td>
                      <td className="small muted">
                        {entry.isDir ? 'Folder' : formatBytesShort(entry.uncompressedSize)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (payload.kind === 'pdf' && payload.objectUrl) {
    return (
      <iframe
        src={payload.objectUrl}
        title={title}
        className="preview-frame"
      />
    );
  }

  if (payload.kind === 'sandboxed' && payload.objectUrl) {
    return (
      <iframe
        src={payload.objectUrl}
        title={title}
        sandbox=""
        className="preview-frame"
      />
    );
  }

  return (
    <div className="preview-box">
      <p>
        Binary document verified ({payload.sizeBytes.toLocaleString()} bytes, <code>{mimeType}</code>).
      </p>
      <p className="muted small">
        Inline rendering is not available for this binary format. Download is available only if your permission includes Download.
      </p>
    </div>
  );
}
