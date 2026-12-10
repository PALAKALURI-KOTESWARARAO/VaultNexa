import { useEffect, useRef, useState } from 'react';

interface DocumentPreviewProps {
  viewUrl: string;
  mimeType: string;
  filename?: string;
  title: string;
  onAccessError?: (status: number, message: string) => void;
}

interface PreviewPayload {
  kind: 'text' | 'image' | 'pdf' | 'sandboxed' | 'binary';
  text?: string;
  objectUrl?: string;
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

function classifyMime(mimeType: string, filename?: string): PreviewPayload['kind'] {
  const lower = mimeType.toLowerCase();
  const ext = filename?.split('.').pop()?.toLowerCase() ?? '';

  if (
    lower === 'text/plain' ||
    lower === 'text/csv' ||
    lower === 'text/markdown' ||
    lower === 'application/json' ||
    lower === 'application/xml' ||
    lower === 'text/xml' ||
    (lower === 'application/octet-stream' &&
      ['txt', 'md', 'csv', 'json', 'xml', 'log', 'yaml', 'yml'].includes(ext))
  ) {
    return 'text';
  }
  if (
    lower === 'image/png' ||
    lower === 'image/jpeg' ||
    lower === 'image/jpg' ||
    lower === 'image/webp' ||
    lower === 'image/gif' ||
    lower === 'image/avif' ||
    lower === 'image/bmp' ||
    lower === 'image/x-icon' ||
    (lower === 'application/octet-stream' &&
      ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp'].includes(ext))
  ) {
    return 'image';
  }
  if (
    lower === 'application/pdf' ||
    (lower === 'application/octet-stream' && ext === 'pdf')
  ) {
    return 'pdf';
  }
  if (lower === 'image/svg+xml' || lower === 'text/html') {
    return 'sandboxed';
  }
  return 'binary';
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
  const [payload, setPayload] = useState<PreviewPayload | null>(null);
  const onAccessErrorRef = useRef(onAccessError);
  onAccessErrorRef.current = onAccessError;

  useEffect(() => {
    let active = true;
    let createdUrl: string | undefined;

    async function load() {
      setLoading(true);
      setError(null);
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
        } else if (kind === 'image' || kind === 'pdf' || kind === 'sandboxed') {
          const blob = new Blob([res.buffer], { type: effectiveMime });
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
    return (
      <div className="preview-media">
        <img src={payload.objectUrl} alt={title} className="preview-img" />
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
